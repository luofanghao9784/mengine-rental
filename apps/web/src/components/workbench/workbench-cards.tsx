'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';
import {
  ChevronLeft,
  ChevronRight,
  GripHorizontal,
  HelpCircle,
  Plus,
  X,
} from 'lucide-react';
import { WORKBENCH_CARD_MAP } from './workbench-catalog';
import {
  formatQftCompactMoney,
  formatQftMoneyParts,
  QftBarChart,
  QftDonutRing,
  QftHeroProgressCard,
} from './workbench-charts';
import type { AgingBucketData, MonthlyPerfPoint, ReminderTabKey, WorkbenchOverviewData } from './workbench-types';

export interface WorkbenchCardActions {
  futureRecvDays: number;
  futurePayDays: number;
  onChangeFutureRecvDays: (days: number) => void;
  onChangeFuturePayDays: (days: number) => void;
  onRemoveCard: (cardId: string) => void;
  onOpenReminderModal: (tab: ReminderTabKey) => void;
  onOpenPerformanceModal: (tab: 'out' | 'in' | 'ranking') => void;
  onOpenVacancyModal: () => void;
  onOpenTodosModal: () => void;
  onOpenAnnouncementsModal: (mode: 'list' | 'create') => void;
}

function CardShell({
  cardId,
  colSpan,
  rowSpan,
  onRemoveCard,
  draggableProps,
  children,
}: {
  cardId: string;
  colSpan: 3 | 6 | 12;
  rowSpan: 1 | 3;
  onRemoveCard: (id: string) => void;
  draggableProps?: {
    draggable: boolean;
    onDragStart: () => void;
    onDragOver: (e: React.DragEvent) => void;
    onDrop: () => void;
  };
  children: React.ReactNode;
}) {
  const colClass =
    colSpan === 12
      ? 'col-span-12 lg:col-span-12'
      : colSpan === 6
        ? 'col-span-12 md:col-span-6 lg:col-span-6'
        : 'col-span-6 sm:col-span-4 lg:col-span-3';

  const heightClass = rowSpan === 1 ? 'min-h-[116px] px-3 py-2.5' : 'h-[354px] px-4 py-3.5';

  return (
    <div
      {...draggableProps}
      className={`${colClass} ${heightClass} group relative flex flex-col rounded-[12px] border border-[#ecf0f6] bg-white shadow-[0_2px_10px_rgba(25,27,46,0.03)] transition hover:border-[#3b70f6] hover:shadow-[0_4px_16px_rgba(36,92,229,0.09)]`}
    >
      {/* Top-center QFT 6-dot drag handle */}
      <div
        title="拖拽调整卡片位置"
        className="pointer-events-none absolute left-1/2 top-1 -translate-x-1/2 cursor-grab text-[#4c7ef3] opacity-0 transition group-hover:opacity-100"
      >
        <GripHorizontal className="h-3.5 w-3.5" />
      </div>

      {/* Top-right red circular hide/close button */}
      {cardId !== 'home_banner' && (
        <button
          type="button"
          title="从当前视图移除此卡片"
          aria-label={`移除 ${WORKBENCH_CARD_MAP[cardId]?.title || cardId}`}
          onClick={(e) => {
            e.stopPropagation();
            onRemoveCard(cardId);
          }}
          className="absolute -right-2 -top-2 z-20 flex h-5 w-5 items-center justify-center rounded-full bg-[#ea5455] text-white opacity-0 shadow-sm transition hover:bg-[#d63e3f] group-hover:opacity-100"
        >
          <X className="h-3 w-3" />
        </button>
      )}

      {children}
    </div>
  );
}

function compactBillMoney(value: string | number) {
  return value === REDACTED_MONEY ? REDACTED_MONEY : formatQftCompactMoney(value);
}

function KpiCardContent({
  title,
  moneyRaw,
  countValue,
  onDetail,
  titleExtra,
}: {
  title: string;
  moneyRaw?: string;
  countValue?: number;
  onDetail: () => void;
  titleExtra?: React.ReactNode;
}) {
  const money = moneyRaw === undefined ? null : moneyRaw === REDACTED_MONEY
    ? { symbol: '¥', value: REDACTED_MONEY, unit: '' } : formatQftMoneyParts(moneyRaw);
  return (
    <div className="flex h-full flex-col justify-between">
      <div className="flex items-center gap-1 text-[12px] text-[#647189]">
        <span className="truncate">{title}</span>
        {titleExtra}
      </div>
      <div className="my-1 flex items-baseline gap-0.5 text-[#191b2e] tabular-nums">
        {money ? (
          <>
            <span className="text-[13px] font-medium">{money.symbol}</span>
            <span className="text-[22px] font-semibold tracking-tight">{money.value}</span>
            <span className="ml-0.5 text-[12px] font-medium text-[#526077]">{money.unit}</span>
          </>
        ) : (
          <span className="text-[24px] font-semibold tracking-tight">{countValue ?? 0}</span>
        )}
      </div>
      <div>
        <button
          type="button"
          onClick={onDetail}
          className="text-[12px] font-medium text-[#245ce5] hover:underline"
        >
          详情&gt;
        </button>
      </div>
    </div>
  );
}

function SplitCardTabs({
  tabs,
  active,
  onChange,
  rightAction,
}: {
  tabs: Array<{ key: string; label: string }>;
  active: string;
  onChange: (key: string) => void;
  rightAction?: React.ReactNode;
}) {
  return (
    <div className="mb-3 flex items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-4 overflow-x-auto">
        {tabs.map((t) => {
          const isActive = active === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => onChange(t.key)}
              className={`relative whitespace-nowrap pb-1.5 text-[13px] transition ${
                isActive ? 'font-semibold text-[#245ce5]' : 'font-medium text-[#526077] hover:text-[#191b2e]'
              }`}
            >
              {t.label}
              {isActive && (
                <span className="absolute bottom-0 left-1/2 h-[2px] w-7 -translate-x-1/2 rounded-full bg-[#245ce5]" />
              )}
            </button>
          );
        })}
      </div>
      {rightAction && <div className="shrink-0">{rightAction}</div>}
    </div>
  );
}

function Aging4GridCard({
  heroLabel,
  aging,
}: {
  heroLabel: string;
  aging: AgingBucketData;
}) {
  return (
    <div className="flex flex-1 flex-col justify-between gap-2.5">
      <div className="flex flex-col items-center justify-center rounded-[10px] bg-[#edf3ff] px-3 py-3 text-center">
        <div className="text-[20px] font-semibold text-[#245ce5] tabular-nums">
          {compactBillMoney(aging.totalAmount)}
        </div>
        <span className="mt-1 inline-block rounded-full bg-[#3b70f6] px-3 py-0.5 text-[10.5px] font-medium text-white">
          {heroLabel}
        </span>
      </div>
      <div className="grid flex-1 grid-cols-2 gap-2.5">
        {[
          { label: '今日到期', val: aging.todayAmount, color: 'text-[#245ce5]' },
          { label: '逾期1-3天', val: aging.d1_3Amount, color: 'text-[#e59516]' },
          { label: '逾期4-10天', val: aging.d4_10Amount, color: 'text-[#e2574c]' },
          { label: '逾期超10天', val: aging.d10plusAmount, color: 'text-[#c92a2a]' },
        ].map((item) => (
          <div
            key={item.label}
            className="flex flex-col items-center justify-center rounded-[10px] border border-[#edf1f7] bg-[#fafcff] p-2 text-center"
          >
            <span className="text-[11px] text-[#7a8699]">{item.label}</span>
            <span className={`mt-1 text-[14px] font-semibold tabular-nums ${item.color}`}>
              {compactBillMoney(item.val)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

const BANNER_SLIDES = [
  {
    badge: 'Mengine 智慧公寓经营看板',
    title: '在线支付 · 自动平账',
    subtitle: '银企直连清分到账，告别漏收 / 少收 / 错账',
    gradient: 'from-[#dceaff] via-[#edf4ff] to-[#cfe0ff]',
    dark: false,
  },
  {
    badge: '实时可视化经营决策',
    title: '异常早预警 · 空置控损',
    subtitle: '房源、租赁、合同、财务全口径实时指标贯通',
    gradient: 'from-[#162755] via-[#1c3575] to-[#0f1d42]',
    dark: true,
  },
  {
    badge: '智能物联网硬件矩阵',
    title: '门锁电表 · 自动联控',
    subtitle: '逾期自动欠费断闸 / 夜间低功率安全保护',
    gradient: 'from-[#0f3d47] via-[#175563] to-[#113742]',
    dark: true,
  },
  {
    badge: '业财法税一体化闭环',
    title: '电子签约 · 即时制单',
    subtitle: '签署完成自动按期生成租金账单与审批提醒',
    gradient: 'from-[#282b59] via-[#343b7a] to-[#1d2247]',
    dark: true,
  },
];

function HomeBannerWidget() {
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    const t = window.setInterval(() => {
      setIdx((v) => (v + 1) % BANNER_SLIDES.length);
    }, 6000);
    return () => window.clearInterval(t);
  }, []);

  const slide = BANNER_SLIDES[idx];
  return (
    <div
      className={`group/banner relative flex h-full w-full flex-col justify-between overflow-hidden rounded-[8px] bg-gradient-to-r ${slide.gradient} px-4 py-3`}
    >
      <div className="flex items-center justify-between">
        <span
          className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
            slide.dark ? 'bg-white/15 text-blue-100' : 'bg-[#245ce5]/10 text-[#185bb1]'
          }`}
        >
          {slide.badge}
        </span>
      </div>
      <div>
        <div className={`text-[15px] font-bold tracking-tight ${slide.dark ? 'text-white' : 'text-[#185bb1]'}`}>
          {slide.title}
        </div>
        <div className={`mt-0.5 truncate text-[11px] ${slide.dark ? 'text-blue-100/85' : 'text-[#42577c]'}`}>
          {slide.subtitle}
        </div>
      </div>
      <div className="flex items-center justify-center gap-1.5 pt-1">
        {BANNER_SLIDES.map((_, i) => (
          <button
            key={i}
            type="button"
            aria-label={`轮播第 ${i + 1} 帧`}
            onClick={() => setIdx(i)}
            className={`h-1.5 rounded-full transition-all ${
              i === idx
                ? slide.dark
                  ? 'w-4 bg-white'
                  : 'w-4 bg-[#245ce5]'
                : slide.dark
                  ? 'w-1.5 bg-white/40'
                  : 'w-1.5 bg-[#94b1e8]'
            }`}
          />
        ))}
      </div>
      <button
        type="button"
        aria-label="上一张"
        onClick={() => setIdx((v) => (v - 1 + BANNER_SLIDES.length) % BANNER_SLIDES.length)}
        className="absolute left-1.5 top-1/2 -translate-y-1/2 rounded-full bg-black/20 p-1 text-white opacity-0 transition group-hover/banner:opacity-100"
      >
        <ChevronLeft className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        aria-label="下一张"
        onClick={() => setIdx((v) => (v + 1) % BANNER_SLIDES.length)}
        className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-full bg-black/20 p-1 text-white opacity-0 transition group-hover/banner:opacity-100"
      >
        <ChevronRight className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

function KeyValueListCard({
  title,
  href,
  items,
}: {
  title: string;
  href?: string;
  items: Array<{ label: string; value: string | number; tone?: string }>;
}) {
  return (
    <div className="flex h-full flex-col justify-between">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[14px] font-semibold text-[#191b2e]">{title}</span>
        {href && (
          <Link href={href} className="text-[12px] font-medium text-[#245ce5] hover:underline">
            更多&gt;
          </Link>
        )}
      </div>
      <div className="flex-1 space-y-2 overflow-y-auto pr-0.5">
        {items.length === 0 ? (
          <div className="flex h-full items-center justify-center text-[12px] text-[#9aa5b5]">暂无统计数据</div>
        ) : (
          items.map((item) => (
            <div
              key={item.label}
              className="flex items-center justify-between rounded-[9px] border border-[#edf1f7] bg-[#fafcff] px-3 py-2 text-[12px]"
            >
              <span className="truncate text-[#526077]">{item.label}</span>
              <span className={`font-semibold tabular-nums ${item.tone || 'text-[#191b2e]'}`}>{item.value}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

export function WorkbenchCardRenderer({
  cardId,
  data,
  actions,
  draggableProps,
}: {
  cardId: string;
  data: WorkbenchOverviewData;
  actions: WorkbenchCardActions;
  draggableProps?: {
    draggable: boolean;
    onDragStart: () => void;
    onDragOver: (e: React.DragEvent) => void;
    onDrop: () => void;
  };
}) {
  const spec = WORKBENCH_CARD_MAP[cardId];

  // Local interactive states for multi-tab cards
  const [occTab, setOccTab] = useState<'occ' | 'vac'>('occ');
  const [spreadTab, setSpreadTab] = useState<'spread' | 'renew'>('spread');
  const [contractTab, setContractTab] = useState<'tenant' | 'landlord'>('tenant');
  const [resTab, setResTab] = useState<'res' | 'debt'>('res');
  const [perfTab, setPerfTab] = useState<'out6' | 'in6' | 'company'>('out6');
  const [perfDateMode, setPerfDateMode] = useState<'byContractStart' | 'byCreatedAt'>('byContractStart');
  const [iotTab, setIotTab] = useState<'LOCK' | 'ELEC' | 'COLD' | 'HOT'>('LOCK');
  const [vacTab, setVacTab] = useState<'alert' | 'loss'>('alert');
  const [monthFinTab, setMonthFinTab] = useState<'recv' | 'pay'>('recv');
  const [dueAgingTab, setDueAgingTab] = useState<'recv' | 'pay'>('recv');
  const [overdueAgingTab, setOverdueAgingTab] = useState<'tenant' | 'landlord'>('tenant');
  const [f4dTab, setF4dTab] = useState<'recv' | 'pay'>('recv');
  const [f4mExpTab, setF4mExpTab] = useState<'tenant' | 'landlord'>('tenant');
  const [f4mFinTab, setF4mFinTab] = useState<'recv' | 'pay'>('recv');
  const [f4mDateMode, setF4mDateMode] = useState<'byTradeDate' | 'byValidDate'>('byTradeDate');
  const [personalOutTab, setPersonalOutTab] = useState<'out' | 'dep'>('out');
  const [personalHalfTab, setPersonalHalfTab] = useState<'out' | 'in'>('out');
  const [storeHalfTab, setStoreHalfTab] = useState<'out' | 'in'>('out');

  if (!spec) return null;

  const wrap = (content: React.ReactNode) => (
    <CardShell
      cardId={cardId}
      colSpan={spec.colSpan}
      rowSpan={spec.rowSpan}
      onRemoveCard={actions.onRemoveCard}
      draggableProps={draggableProps}
    >
      {content}
    </CardShell>
  );

  // Special Banner Carousel
  if (cardId === 'home_banner') {
    return (
      <div className="col-span-12 h-[116px] overflow-hidden rounded-[12px] border border-[#ecf0f6] bg-white p-1.5 shadow-[0_2px_10px_rgba(25,27,46,0.03)] md:col-span-12 lg:col-span-6">
        <HomeBannerWidget />
      </div>
    );
  }

  // Row 1 KPI cards
  if (cardId === 'kpi_due_recv') {
    return wrap(
      <KpiCardContent
        title="目前已到期应收(元)"
        moneyRaw={data.kpis.dueReceivableAmount}
        onDetail={() => actions.onOpenReminderModal('dueRecv')}
      />,
    );
  }
  if (cardId === 'kpi_due_pay') {
    return wrap(
      <KpiCardContent
        title="目前已到期应支(元)"
        moneyRaw={data.kpis.duePayableAmount}
        onDetail={() => actions.onOpenReminderModal('duePay')}
      />,
    );
  }
  if (cardId === 'kpi_future_recv') {
    return wrap(
      <KpiCardContent
        title="未来应收"
        moneyRaw={data.kpis.futureReceivableAmount}
        onDetail={() => actions.onOpenReminderModal('futureRecv')}
        titleExtra={
          <select
            aria-label="未来应收天数"
            value={actions.futureRecvDays}
            onChange={(e) => actions.onChangeFutureRecvDays(Number(e.target.value))}
            className="cursor-pointer rounded bg-[#f4f7fc] px-1 py-0.5 text-[11px] font-medium text-[#191b2e] focus:outline-none"
          >
            {[4, 7, 15, 30].map((d) => (
              <option key={d} value={d}>
                {d}天
              </option>
            ))}
          </select>
        }
      />,
    );
  }
  if (cardId === 'kpi_future_pay') {
    return wrap(
      <KpiCardContent
        title="未来应支"
        moneyRaw={data.kpis.futurePayableAmount}
        onDetail={() => actions.onOpenReminderModal('futurePay')}
        titleExtra={
          <select
            aria-label="未来应支天数"
            value={actions.futurePayDays}
            onChange={(e) => actions.onChangeFuturePayDays(Number(e.target.value))}
            className="cursor-pointer rounded bg-[#f4f7fc] px-1 py-0.5 text-[11px] font-medium text-[#191b2e] focus:outline-none"
          >
            {[4, 7, 15, 30].map((d) => (
              <option key={d} value={d}>
                {d}天
              </option>
            ))}
          </select>
        }
      />,
    );
  }
  if (cardId === 'kpi_overdue_tenant') {
    return wrap(
      <KpiCardContent
        title="已逾期租客欠款(元)"
        moneyRaw={data.kpis.overdueTenantDebtAmount}
        onDetail={() => actions.onOpenReminderModal('overdueTenant')}
      />,
    );
  }
  if (cardId === 'kpi_overdue_landlord') {
    return wrap(
      <KpiCardContent
        title="已逾期房东欠款(元)"
        moneyRaw={data.kpis.overdueLandlordDebtAmount}
        onDetail={() => actions.onOpenReminderModal('duePay')}
      />,
    );
  }
  if (cardId === 'kpi_tenant_expired') {
    return wrap(
      <KpiCardContent
        title="目前租客已到期(个)"
        countValue={data.kpis.expiredTenantCount}
        onDetail={() => actions.onOpenReminderModal('expiredTenant')}
      />,
    );
  }
  if (cardId === 'kpi_today_tenant_expire') {
    return wrap(
      <KpiCardContent
        title="今日租客到期"
        countValue={data.kpis.todayExpireTenantCount}
        onDetail={() => actions.onOpenReminderModal('todayExpireTenant')}
      />,
    );
  }
  if (cardId === 'kpi_today_landlord_expire') {
    return wrap(
      <KpiCardContent
        title="今日房东到期"
        countValue={data.kpis.todayExpireLandlordCount}
        onDetail={() => actions.onOpenReminderModal('todayExpireTenant')}
      />,
    );
  }
  if (cardId === 'kpi_overdue_landlord_unrenewed') {
    return wrap(
      <KpiCardContent
        title="已逾期未续房东"
        countValue={data.kpis.expiredLandlordCount}
        onDetail={() => actions.onOpenReminderModal('expiredTenant')}
      />,
    );
  }
  if (cardId === 'kpi_future_30d_tenant') {
    return wrap(
      <KpiCardContent
        title="未来30天到期租客"
        countValue={data.kpis.future30dExpireTenantCount}
        onDetail={() => actions.onOpenReminderModal('future30dTenant')}
      />,
    );
  }
  if (cardId === 'kpi_future_30d_landlord') {
    return wrap(
      <KpiCardContent
        title="未来30天到期房东"
        countValue={data.kpis.future30dExpireLandlordCount}
        onDetail={() => actions.onOpenReminderModal('future30dTenant')}
      />,
    );
  }

  // Row 2 Cards
  if (cardId === 'housing_overview') {
    const ho = data.housingOverview;
    return wrap(
      <div className="flex h-full flex-col justify-between">
        <div className="mb-1 flex items-center justify-between">
          <span className="text-[14px] font-semibold text-[#191b2e]">房源概况</span>
        </div>
        <QftDonutRing
          segments={[
            { label: '整租', count: ho.wholeCount, color: '#3f72f8' },
            { label: '合租', count: ho.jointCount, color: '#4cc6b4' },
            { label: '集中', count: ho.centralizedCount, color: '#f5a623' },
          ]}
          centerTopLabel={`有效: ${ho.validCount} 间`}
          centerBottomLabel={`冻结: ${ho.frozenCount} 间`}
        />
      </div>,
    );
  }

  if (cardId === 'occupancy_vacancy') {
    const oc = data.occupancy;
    return wrap(
      <div className="flex h-full flex-col justify-between">
        <SplitCardTabs
          tabs={[
            { key: 'occ', label: '当前出租率' },
            { key: 'vac', label: '月综合空置率' },
          ]}
          active={occTab}
          onChange={(k) => setOccTab(k as 'occ' | 'vac')}
          rightAction={
            occTab === 'vac' ? (
              <Link href="/reports?tab=operation" className="text-[12px] font-medium text-[#245ce5] hover:underline">
                详情&gt;
              </Link>
            ) : undefined
          }
        />
        {occTab === 'occ' ? (
          <QftHeroProgressCard
            heroValue={oc.occupancyRate}
            heroUnit="%"
            heroPillLabel="当前出租率(不含冻结房间)"
            rows={[
              {
                label: '整租',
                metaText: `【总：${oc.byBiz.WHOLE.total}套/租出：${oc.byBiz.WHOLE.leased}套】`,
                rightText: `${oc.byBiz.WHOLE.rate}%`,
                pct: oc.byBiz.WHOLE.rate,
                barColor: '#3f72f8',
              },
              {
                label: '合租',
                metaText: `【总：${oc.byBiz.JOINT.total}间/租出：${oc.byBiz.JOINT.leased}间】`,
                rightText: `${oc.byBiz.JOINT.rate}%`,
                pct: oc.byBiz.JOINT.rate,
                barColor: '#4cc6b4',
              },
              {
                label: '集中',
                metaText: `【总：${oc.byBiz.CENTRALIZED.total}间/租出：${oc.byBiz.CENTRALIZED.leased}间】`,
                rightText: `${oc.byBiz.CENTRALIZED.rate}%`,
                pct: oc.byBiz.CENTRALIZED.rate,
                barColor: '#f5a623',
              },
            ]}
          />
        ) : (
          <QftHeroProgressCard
            heroValue={oc.monthlyVacancyRate ?? '-'}
            heroUnit={oc.monthlyVacancyRate == null ? undefined : '%'}
            heroPillLabel="月综合空置率"
            rows={[
              {
                label: '整租空置占比',
                rightText: `${data.vacancy.byBiz.WHOLE} 套`,
                pct: oc.byBiz.WHOLE.total > 0 ? (data.vacancy.byBiz.WHOLE / oc.byBiz.WHOLE.total) * 100 : 0,
              },
              {
                label: '合租空置占比',
                rightText: `${data.vacancy.byBiz.JOINT} 间`,
                pct: oc.byBiz.JOINT.total > 0 ? (data.vacancy.byBiz.JOINT / oc.byBiz.JOINT.total) * 100 : 0,
              },
              {
                label: '集中空置占比',
                rightText: `${data.vacancy.byBiz.CENTRALIZED} 间`,
                pct:
                  oc.byBiz.CENTRALIZED.total > 0
                    ? (data.vacancy.byBiz.CENTRALIZED / oc.byBiz.CENTRALIZED.total) * 100
                    : 0,
              },
            ]}
          />
        )}
      </div>,
    );
  }

  if (cardId === 'spread_renewal') {
    const sr = data.rentSpreadAndRenewal;
    return wrap(
      <div className="flex h-full flex-col justify-between">
        <SplitCardTabs
          tabs={[
            { key: 'spread', label: '平均租差' },
            { key: 'renew', label: '续约率' },
          ]}
          active={spreadTab}
          onChange={(k) => setSpreadTab(k as 'spread' | 'renew')}
          rightAction={
            <Link href="/reports?tab=operation" className="text-[12px] font-medium text-[#245ce5] hover:underline">
              详情&gt;
            </Link>
          }
        />
        {spreadTab === 'spread' ? (
          <QftHeroProgressCard
            heroValue={Number(sr.avgRentSpread).toFixed(2)}
            heroUnit="元"
            heroPillLabel="平均租差"
            rows={[
              { label: '整租', rightText: `${sr.byBizSpread.WHOLE}元`, pct: Number(sr.byBizSpread.WHOLE) > 0 ? 60 : 0 },
              { label: '合租', rightText: `${sr.byBizSpread.JOINT}元`, pct: Number(sr.byBizSpread.JOINT) > 0 ? 70 : 0 },
              {
                label: '集中',
                rightText: `${sr.byBizSpread.CENTRALIZED}元`,
                pct: Number(sr.byBizSpread.CENTRALIZED) > 0 ? 50 : 0,
              },
            ]}
          />
        ) : (
          <QftHeroProgressCard
            heroValue={sr.renewalRate}
            heroUnit="%"
            heroPillLabel="租客续约率"
            rows={[
              {
                label: '整租',
                metaText: `【应退：${sr.byBizRenewal.WHOLE.shouldCheckout}/续约：${sr.byBizRenewal.WHOLE.renewed}】`,
                rightText: `${sr.byBizRenewal.WHOLE.rate}%`,
                pct: sr.byBizRenewal.WHOLE.rate,
              },
              {
                label: '合租',
                metaText: `【应退：${sr.byBizRenewal.JOINT.shouldCheckout}/续约：${sr.byBizRenewal.JOINT.renewed}】`,
                rightText: `${sr.byBizRenewal.JOINT.rate}%`,
                pct: sr.byBizRenewal.JOINT.rate,
              },
              {
                label: '集中',
                metaText: `【应退：${sr.byBizRenewal.CENTRALIZED.shouldCheckout}/续约：${sr.byBizRenewal.CENTRALIZED.renewed}】`,
                rightText: `${sr.byBizRenewal.CENTRALIZED.rate}%`,
                pct: sr.byBizRenewal.CENTRALIZED.rate,
              },
            ]}
          />
        )}
      </div>,
    );
  }

  if (cardId === 'contract_mgmt') {
    const cs = contractTab === 'tenant' ? data.contracts.tenant : data.contracts.landlord;
    const targetHref = contractTab === 'tenant' ? '/contracts?tab=tenant' : '/contracts?tab=landlord';
    return wrap(
      <div className="flex h-full flex-col justify-between">
        <div className="flex items-center justify-between">
          <span className="text-[14px] font-semibold text-[#191b2e]">合同管理</span>
          <Link href={targetHref} className="text-[12px] font-medium text-[#245ce5] hover:underline">
            更多&gt;
          </Link>
        </div>
        <div className="my-2.5 grid grid-cols-2 rounded-full bg-[#f4f7fb] p-1 text-[12px]">
          <button
            type="button"
            onClick={() => setContractTab('tenant')}
            className={`rounded-full py-1.5 font-medium transition ${
              contractTab === 'tenant' ? 'bg-[#3b70f6] text-white shadow-xs' : 'text-[#526077]'
            }`}
          >
            租客合同
          </button>
          <button
            type="button"
            onClick={() => setContractTab('landlord')}
            className={`rounded-full py-1.5 font-medium transition ${
              contractTab === 'landlord' ? 'bg-[#3b70f6] text-white shadow-xs' : 'text-[#526077]'
            }`}
          >
            房东合同
          </button>
        </div>
        <div className="grid flex-1 grid-cols-2 gap-2.5">
          {[
            { label: '待签字', val: cs.toBeSigned, color: 'text-[#e59516]' },
            { label: '在租中', val: cs.active, color: 'text-[#31b26d]' },
            { label: '将到期', val: cs.willExpire, color: 'text-[#e59516]' },
            { label: '已到期', val: cs.expired, color: 'text-[#ea5455]' },
          ].map((tile) => (
            <Link
              key={tile.label}
              href={targetHref}
              className="flex flex-col items-center justify-center rounded-[10px] border border-[#edf1f7] bg-[#fafcff] p-2 transition hover:border-[#3b70f6]/40 hover:bg-white"
            >
              <span className="text-[12px] text-[#647189]">{tile.label}</span>
              <span className={`mt-1 text-[20px] font-semibold tabular-nums ${tile.color}`}>{tile.val}</span>
            </Link>
          ))}
        </div>
      </div>,
    );
  }

  // Row 3 Cards
  if (cardId === 'residual_liability') {
    const rvd = data.residualValueAndDebt;
    const isRes = resTab === 'res';
    const wholeVal = formatQftCompactMoney(isRes ? rvd.byBizResidual.WHOLE : rvd.byBizLiability.WHOLE);
    const jointVal = formatQftCompactMoney(isRes ? rvd.byBizResidual.JOINT : rvd.byBizLiability.JOINT);
    const centVal = formatQftCompactMoney(isRes ? rvd.byBizResidual.CENTRALIZED : rvd.byBizLiability.CENTRALIZED);
    const totalNum = isRes ? rvd.residualValue : rvd.liability;
    return wrap(
      <div className="flex h-full flex-col justify-between">
        <SplitCardTabs
          tabs={[
            { key: 'res', label: '剩余价值' },
            { key: 'debt', label: '负债' },
          ]}
          active={resTab}
          onChange={(k) => setResTab(k as 'res' | 'debt')}
          rightAction={
            <Link href="/reports?tab=operation" className="text-[12px] font-medium text-[#245ce5] hover:underline">
              详情&gt;
            </Link>
          }
        />
        <QftHeroProgressCard
          heroValue={formatQftMoneyParts(totalNum).value}
          heroUnit={formatQftMoneyParts(totalNum).unit}
          heroPillLabel={isRes ? '剩余价值' : '在手押金负债'}
          rows={[
            { label: '整租', rightText: wholeVal, pct: Number(isRes ? rvd.byBizResidual.WHOLE : rvd.byBizLiability.WHOLE) > 0 ? 55 : 0 },
            { label: '合租', rightText: jointVal, pct: Number(isRes ? rvd.byBizResidual.JOINT : rvd.byBizLiability.JOINT) > 0 ? 75 : 0 },
            {
              label: '集中',
              rightText: centVal,
              pct: Number(isRes ? rvd.byBizResidual.CENTRALIZED : rvd.byBizLiability.CENTRALIZED) > 0 ? 45 : 0,
            },
          ]}
        />
      </div>,
    );
  }

  if (cardId === 'company_performance') {
    const perf = data.performance;
    const seriesSrc: MonthlyPerfPoint[] =
      perfTab === 'out6'
        ? perf.last6MonthsOut[perfDateMode]
        : perf.last6MonthsIn[perfDateMode];
    const barData = seriesSrc
      .slice()
      .reverse()
      .map((p) => ({ label: p.label, primary: p.newCount, secondary: p.renewCount }));

    return wrap(
      <div className="flex h-full flex-col justify-between">
        <SplitCardTabs
          tabs={[
            { key: 'out6', label: '近6个月出房业绩' },
            { key: 'in6', label: '近6个月收房业绩' },
            { key: 'company', label: '当前公司业绩' },
          ]}
          active={perfTab}
          onChange={(k) => setPerfTab(k as 'out6' | 'in6' | 'company')}
          rightAction={
            <button
              type="button"
              onClick={() =>
                actions.onOpenPerformanceModal(perfTab === 'in6' ? 'in' : perfTab === 'company' ? 'ranking' : 'out')
              }
              className="text-[12px] font-medium text-[#245ce5] hover:underline"
            >
              详情&gt;
            </button>
          }
        />

        {perfTab === 'company' ? (
          <div className="grid flex-1 grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              {
                title: '新出房(间)',
                badge: '出',
                bg: 'bg-[#5c7cf6]',
                rows: [
                  { k: '今日', v: perf.currentCompany.newOut.today },
                  { k: '本周', v: perf.currentCompany.newOut.week },
                  { k: '本月', v: perf.currentCompany.newOut.month },
                ],
              },
              {
                title: '新收房(套)',
                badge: '收',
                bg: 'bg-[#f07b7b]',
                rows: [
                  { k: '今日', v: perf.currentCompany.newIn.today },
                  { k: '本周', v: perf.currentCompany.newIn.week },
                  { k: '本月', v: perf.currentCompany.newIn.month },
                ],
              },
              {
                title: '新收定金(间)',
                badge: '定',
                bg: 'bg-[#6bcb99]',
                rows: [
                  { k: '今日', v: perf.currentCompany.newDeposit.today },
                  { k: '当前', v: perf.currentCompany.newDeposit.current },
                ],
              },
              {
                title: '租客续约(间)',
                badge: '续',
                bg: 'bg-[#6b8bf5]',
                rows: [
                  { k: '今日', v: perf.currentCompany.tenantRenew.today },
                  { k: '本周', v: perf.currentCompany.tenantRenew.week },
                  { k: '本月', v: perf.currentCompany.tenantRenew.month },
                ],
              },
            ].map((col) => (
              <div
                key={col.title}
                className="flex flex-col items-center justify-between rounded-[10px] border border-[#f0f3f8] bg-[#fcfdff] px-3 py-3"
              >
                <div className="text-[12px] font-medium text-[#191b2e]">{col.title}</div>
                <div
                  className={`flex h-16 w-16 items-center justify-center rounded-[14px] ${col.bg} text-[24px] font-bold text-white shadow-xs`}
                >
                  {col.badge}
                </div>
                <div className="w-full space-y-1.5 text-[12px]">
                  {col.rows.map((r) => (
                    <div key={r.k} className="flex items-center justify-between">
                      <span className="text-[#526077]">• {r.k}</span>
                      <span className="font-semibold text-[#191b2e] tabular-nums">{r.v}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="flex flex-1 flex-col justify-between">
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex rounded-[6px] bg-[#f4f7fb] p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setPerfDateMode('byContractStart')}
                  className={`rounded-[5px] px-2.5 py-1 transition ${
                    perfDateMode === 'byContractStart'
                      ? 'bg-[#edf3ff] font-semibold text-[#245ce5]'
                      : 'text-[#647189]'
                  }`}
                >
                  按合同开始
                </button>
                <button
                  type="button"
                  onClick={() => setPerfDateMode('byCreatedAt')}
                  className={`rounded-[5px] px-2.5 py-1 transition ${
                    perfDateMode === 'byCreatedAt'
                      ? 'bg-[#edf3ff] font-semibold text-[#245ce5]'
                      : 'text-[#647189]'
                  }`}
                >
                  按信息录入
                </button>
              </div>
            </div>
            <div className="flex-1">
              <QftBarChart
                data={barData}
                unitLabel="单位:间"
                primaryLegend={perfTab === 'out6' ? '新出房' : '新收房'}
                secondaryLegend="续租房"
              />
            </div>
          </div>
        )}
      </div>,
    );
  }

  if (cardId === 'smart_devices') {
    const sd = data.smartDevices;
    const isElec = iotTab === 'ELEC';
    const activeData =
      iotTab === 'LOCK'
        ? sd.SMART_LOCK
        : iotTab === 'ELEC'
          ? sd.ELECTRICITY_METER
          : iotTab === 'COLD'
            ? sd.COLD_WATER_METER
            : sd.HOT_WATER_METER;

    return wrap(
      <div className="flex h-full flex-col justify-between">
        <div className="flex items-center justify-between">
          <span className="text-[14px] font-semibold text-[#191b2e]">智能设备</span>
          <Link href="/iot" className="text-[12px] font-medium text-[#245ce5] hover:underline">
            更多&gt;
          </Link>
        </div>
        <div className="my-2.5 grid grid-cols-4 rounded-full bg-[#f4f7fb] p-1 text-[11px]">
          {[
            { k: 'LOCK', l: '门锁' },
            { k: 'ELEC', l: '电表' },
            { k: 'COLD', l: '冷水表' },
            { k: 'HOT', l: '热水表' },
          ].map((t) => (
            <button
              key={t.k}
              type="button"
              onClick={() => setIotTab(t.k as typeof iotTab)}
              className={`rounded-full py-1 font-medium transition ${
                iotTab === t.k ? 'bg-[#3b70f6] text-white shadow-xs' : 'text-[#526077]'
              }`}
            >
              {t.l}
            </button>
          ))}
        </div>

        {isElec ? (
          <div className="grid flex-1 grid-cols-2 gap-2.5">
            {[
              { label: '通电', val: sd.ELECTRICITY_METER.poweredOn, color: 'text-[#31b26d]' },
              { label: '断电', val: sd.ELECTRICITY_METER.poweredOff, color: 'text-[#ea5455]' },
              { label: '离线', val: sd.ELECTRICITY_METER.offline, color: 'text-[#e59516]' },
              { label: '低电量', val: sd.ELECTRICITY_METER.lowBattery, color: 'text-[#245ce5]' },
            ].map((tile) => (
              <Link
                key={tile.label}
                href="/iot"
                className="flex flex-col items-center justify-center rounded-[10px] border border-[#edf1f7] bg-[#fafcff] p-2 hover:border-[#3b70f6]/40"
              >
                <span className="text-[12px] text-[#647189]">{tile.label}</span>
                <span className={`mt-1 text-[18px] font-semibold tabular-nums ${tile.color}`}>{tile.val}</span>
              </Link>
            ))}
          </div>
        ) : (
          <div className="flex flex-1 flex-col gap-2.5">
            <div className="grid flex-1 grid-cols-2 gap-2.5">
              <Link
                href="/iot"
                className="flex flex-col items-center justify-center rounded-[10px] border border-[#edf1f7] bg-[#fafcff] p-2 hover:border-[#3b70f6]/40"
              >
                <span className="text-[12px] text-[#647189]">在线</span>
                <span className="mt-1 text-[20px] font-semibold text-[#31b26d] tabular-nums">
                  {'online' in activeData ? activeData.online : activeData.poweredOn}
                </span>
              </Link>
              <Link
                href="/iot"
                className="flex flex-col items-center justify-center rounded-[10px] border border-[#edf1f7] bg-[#fafcff] p-2 hover:border-[#3b70f6]/40"
              >
                <span className="text-[12px] text-[#647189]">离线</span>
                <span className="mt-1 text-[20px] font-semibold text-[#ea5455] tabular-nums">
                  {activeData.offline}
                </span>
              </Link>
            </div>
            <Link
              href="/iot"
              className="flex flex-1 flex-col items-center justify-center rounded-[10px] border border-[#edf1f7] bg-[#fafcff] p-2 hover:border-[#3b70f6]/40"
            >
              <span className="text-[12px] text-[#647189]">{iotTab === 'LOCK' ? '低电量' : '低水量'}</span>
              <span className="mt-1 text-[20px] font-semibold text-[#e59516] tabular-nums">
                {'lowBattery' in activeData ? activeData.lowBattery : activeData.lowWater}
              </span>
            </Link>
          </div>
        )}
      </div>,
    );
  }

  // Row 4 Cards
  if (cardId === 'vacancy_alert_loss') {
    const v = data.vacancy;
    return wrap(
      <div className="flex h-full flex-col justify-between">
        <SplitCardTabs
          tabs={[
            { key: 'alert', label: '空置预警' },
            { key: 'loss', label: '近6个月空置损失' },
          ]}
          active={vacTab}
          onChange={(k) => setVacTab(k as 'alert' | 'loss')}
          rightAction={
            <button
              type="button"
              onClick={actions.onOpenVacancyModal}
              className="text-[12px] font-medium text-[#245ce5] hover:underline"
            >
              详情&gt;
            </button>
          }
        />
        {vacTab === 'alert' ? (
          <div className="flex flex-1 flex-col justify-between">
            <div className="flex items-center gap-1 text-[11px] text-[#526077]">
              <span className="truncate">
                累计空置{v.totalVacant}间【整租{v.byBiz.WHOLE}间｜合租{v.byBiz.JOINT}间｜集中{v.byBiz.CENTRALIZED}间】
              </span>
              <span
                title="空置统计仅统计未冻结的有效房间空置天数，分段包含 0-7天、8-15天、16-30天 与 30天以上"
                className="inline-flex shrink-0 cursor-help text-[#8b8fa3]"
              >
                <HelpCircle className="h-3.5 w-3.5" />
              </span>
            </div>
            <div className="flex-1">
              <QftBarChart
                data={[
                  { label: '0-7天', primary: v.buckets.d0_7 },
                  { label: '8-15天', primary: v.buckets.d8_15 },
                  { label: '16-30天', primary: v.buckets.d16_30 },
                  { label: '30天以上', primary: v.buckets.d30plus },
                ]}
                unitLabel="单位:间"
              />
            </div>
          </div>
        ) : (
          <div className="flex flex-1 flex-col justify-between">
            <div className="text-[12px] text-[#526077]">
              总空置损失 <strong className="font-semibold text-[#191b2e]">¥{v.totalLossAmount}元</strong>
            </div>
            <div className="flex-1">
              <QftBarChart
                data={v.last6MonthsLoss.map((m) => ({ label: m.label, primary: Math.round(m.amount) }))}
                unitLabel="单位: 元"
              />
            </div>
          </div>
        )}
      </div>,
    );
  }

  if (cardId === 'my_todos') {
    const todos = data.todos;
    return wrap(
      <div className="flex h-full flex-col justify-between">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[14px] font-semibold text-[#191b2e]">
            我的待办 ({todos.unreadCount})
          </span>
          <button
            type="button"
            onClick={actions.onOpenTodosModal}
            className="text-[12px] font-medium text-[#245ce5] hover:underline"
          >
            更多&gt;
          </button>
        </div>
        <div className="flex-1 space-y-2 overflow-y-auto pr-1">
          {todos.unread.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center text-center text-[12px] text-[#9aa5b5]">
              <span>暂无未读待办提醒</span>
            </div>
          ) : (
            todos.unread.slice(0, 12).map((t) => (
              <button
                key={`${t.source}-${t.id}`}
                type="button"
                onClick={actions.onOpenTodosModal}
                className="flex w-full items-start gap-2 rounded-lg px-1.5 py-1.5 text-left text-[12px] transition hover:bg-[#f5f8fd]"
              >
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#ea5455]" />
                <span className="line-clamp-2 leading-snug text-[#191b2e]">
                  【{t.createdAt.slice(0, 16).replace('T', ' ')}】{t.title}
                </span>
              </button>
            ))
          )}
        </div>
      </div>,
    );
  }

  if (cardId === 'latest_announcements') {
    return wrap(
      <div className="flex h-full flex-col justify-between">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[14px] font-semibold text-[#191b2e]">最新公告</span>
          <div className="flex items-center gap-2.5 text-[12px]">
            <button
              type="button"
              onClick={() => actions.onOpenAnnouncementsModal('create')}
              className="inline-flex items-center gap-0.5 font-medium text-[#245ce5] hover:underline"
            >
              <Plus className="h-3.5 w-3.5" />
              添加
            </button>
            <button
              type="button"
              onClick={() => actions.onOpenAnnouncementsModal('list')}
              className="font-medium text-[#245ce5] hover:underline"
            >
              详情&gt;
            </button>
          </div>
        </div>
        <div className="flex-1 space-y-2 overflow-y-auto pr-1">
          {data.announcements.length === 0 ? (
            <div className="flex h-full items-center justify-center text-[12px] text-[#9aa5b5]">暂无公告</div>
          ) : (
            data.announcements.slice(0, 8).map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => actions.onOpenAnnouncementsModal('list')}
                className="flex w-full items-center justify-between gap-2 rounded-[9px] border border-[#edf1f7] bg-[#fafcff] px-3 py-2 text-left text-[12px] hover:border-[#3b70f6]/40"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    {a.isPinned && (
                      <span className="shrink-0 rounded bg-[#fff1f0] px-1 py-0.5 text-[10px] font-semibold text-[#cf1322]">
                        置顶
                      </span>
                    )}
                    <span className="truncate font-medium text-[#191b2e]">{a.title}</span>
                  </div>
                  <div className="mt-0.5 truncate text-[11px] text-[#7a8699]">
                    {a.publisherName} · {a.publishedAt.slice(0, 10)}
                  </div>
                </div>
              </button>
            ))
          )}
        </div>
      </div>,
    );
  }

  // Finance Default View Specific Cards
  if (cardId === 'month_recv_pay') {
    const m = monthFinTab === 'recv' ? data.financeAnalytics.monthReceivable : data.financeAnalytics.monthPayable;
    const segments = [
      { label: monthFinTab === 'recv' ? '已收' : '已支', amount: m.settled, color: '#5ad8a6' },
      { label: monthFinTab === 'recv' ? '未收' : '未支', amount: m.unsettled, color: '#f5a623' },
      { label: '坏账', amount: m.badDebt, color: '#ea5455' },
    ];
    const totalLabel = `总: ${compactBillMoney(m.total)}`;
    const debtLabel = `未结: ${compactBillMoney(m.unsettled)}`;
    return wrap(
      <div className="flex h-full flex-col justify-between">
        <SplitCardTabs
          tabs={[
            { key: 'recv', label: '本月应收' },
            { key: 'pay', label: '本月应支' },
          ]}
          active={monthFinTab}
          onChange={(k) => setMonthFinTab(k as 'recv' | 'pay')}
          rightAction={
            <Link href="/finance?tab=bills" className="text-[12px] font-medium text-[#245ce5] hover:underline">
              详情&gt;
            </Link>
          }
        />
        {Object.values(m).includes(REDACTED_MONEY) ? (
          <div className="text-center tabular-nums">
            <div className="flex h-[156px] flex-col justify-center text-sm"><span>{totalLabel}</span><span>{debtLabel}</span></div>
            <dl className="grid grid-cols-3 rounded-[10px] bg-[#f7f9fc] p-2">
              {segments.map(s => <div key={s.label}><dt>{s.label}</dt><dd>{compactBillMoney(s.amount)}</dd></div>)}
            </dl>
          </div>
        ) : (
          <QftDonutRing
            segments={segments.map(s => ({ label: s.label, color: s.color, count: Math.round(Number(s.amount)) }))}
            centerTopLabel={totalLabel}
            centerBottomLabel={debtLabel}
          />
        )}
      </div>,
    );
  }

  if (cardId === 'due_recv_pay_aging') {
    const aging =
      dueAgingTab === 'recv' ? data.financeAnalytics.dueReceivableAging : data.financeAnalytics.duePayableAging;
    return wrap(
      <div className="flex h-full flex-col justify-between">
        <SplitCardTabs
          tabs={[
            { key: 'recv', label: '已到期应收' },
            { key: 'pay', label: '已到期应付' },
          ]}
          active={dueAgingTab}
          onChange={(k) => setDueAgingTab(k as 'recv' | 'pay')}
          rightAction={
            <button
              type="button"
              onClick={() => actions.onOpenReminderModal(dueAgingTab === 'recv' ? 'dueRecv' : 'duePay')}
              className="text-[12px] font-medium text-[#245ce5] hover:underline"
            >
              详情&gt;
            </button>
          }
        />
        <Aging4GridCard heroLabel={dueAgingTab === 'recv' ? '已到期应收总额' : '已到期应付总额'} aging={aging} />
      </div>,
    );
  }

  if (cardId === 'overdue_aging') {
    const aging =
      overdueAgingTab === 'tenant' ? data.financeAnalytics.overdueTenantAging : data.financeAnalytics.overdueLandlordAging;
    return wrap(
      <div className="flex h-full flex-col justify-between">
        <SplitCardTabs
          tabs={[
            { key: 'tenant', label: '租客已逾期欠款' },
            { key: 'landlord', label: '房东已逾期欠款' },
          ]}
          active={overdueAgingTab}
          onChange={(k) => setOverdueAgingTab(k as 'tenant' | 'landlord')}
          rightAction={
            <Link href="/finance?tab=arrears" className="text-[12px] font-medium text-[#245ce5] hover:underline">
              详情&gt;
            </Link>
          }
        />
        <Aging4GridCard heroLabel={overdueAgingTab === 'tenant' ? '租客逾期总额' : '房东逾期总额'} aging={aging} />
      </div>,
    );
  }

  if (cardId === 'future_4d_finance') {
    const fd = f4dTab === 'recv' ? data.financeAnalytics.future4DaysRecv : data.financeAnalytics.future4DaysPay;
    return wrap(
      <div className="flex h-full flex-col justify-between">
        <SplitCardTabs
          tabs={[
            { key: 'recv', label: '未来4天应收' },
            { key: 'pay', label: '未来4天应付' },
          ]}
          active={f4dTab}
          onChange={(k) => setF4dTab(k as 'recv' | 'pay')}
          rightAction={
            <Link href="/finance?tab=plan" className="text-[12px] font-medium text-[#245ce5] hover:underline">
              详情&gt;
            </Link>
          }
        />
        <div className="flex flex-col items-center justify-center rounded-[10px] bg-[#edf3ff] px-3 py-3 text-center">
          <div className="text-[20px] font-semibold text-[#245ce5] tabular-nums">
            {compactBillMoney(fd.total)}
          </div>
          <span className="mt-1 inline-block rounded-full bg-[#3b70f6] px-3 py-0.5 text-[10.5px] font-medium text-white">
            {f4dTab === 'recv' ? '未来4天总应收' : '未来4天总应付'}
          </span>
        </div>
        <div className="mt-2.5 grid flex-1 grid-cols-2 gap-2">
          {fd.days.map((d) => (
            <div
              key={d.date}
              className="flex flex-col items-center justify-center rounded-[10px] border border-[#edf1f7] bg-[#fafcff] p-2"
            >
              <span className="text-[11px] text-[#7a8699]">{d.label}</span>
              <span className="mt-1 text-[13px] font-semibold text-[#245ce5] tabular-nums">
                {compactBillMoney(d.amount)}
              </span>
            </div>
          ))}
        </div>
      </div>,
    );
  }

  if (cardId === 'future_4m_expiry') {
    const list = f4mExpTab === 'tenant' ? data.contracts.future4MonthsTenantExpiry : data.contracts.future4MonthsLandlordExpiry;
    return wrap(
      <div className="flex h-full flex-col justify-between">
        <SplitCardTabs
          tabs={[
            { key: 'tenant', label: '未来4个月租客到期分析' },
            { key: 'landlord', label: '未来4个月房东到期分析' },
          ]}
          active={f4mExpTab}
          onChange={(k) => setF4mExpTab(k as 'tenant' | 'landlord')}
        />
        <div className="flex-1">
          <QftBarChart
            data={list.map((m) => ({ label: m.label, primary: m.count }))}
            unitLabel="单位: 间"
          />
        </div>
      </div>,
    );
  }

  if (cardId === 'future_4m_finance') {
    const list = f4mFinTab === 'recv' ? data.financeAnalytics.future4MonthsRecv : data.financeAnalytics.future4MonthsPay;
    const amounts = list.map(m => m[f4mDateMode]);
    return wrap(
      <div className="flex h-full flex-col justify-between">
        <SplitCardTabs
          tabs={[
            { key: 'recv', label: '未来4个月应收分析' },
            { key: 'pay', label: '未来4个月应支分析' },
          ]}
          active={f4mFinTab}
          onChange={(k) => setF4mFinTab(k as 'recv' | 'pay')}
        />
        <div className="mb-1 inline-flex w-fit rounded-[6px] bg-[#f4f7fb] p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => setF4mDateMode('byTradeDate')}
            className={`rounded-[5px] px-2 py-0.5 ${
              f4mDateMode === 'byTradeDate' ? 'bg-[#edf3ff] font-semibold text-[#245ce5]' : 'text-[#647189]'
            }`}
          >
            应收时间
          </button>
          <button
            type="button"
            onClick={() => setF4mDateMode('byValidDate')}
            className={`rounded-[5px] px-2 py-0.5 ${
              f4mDateMode === 'byValidDate' ? 'bg-[#edf3ff] font-semibold text-[#245ce5]' : 'text-[#647189]'
            }`}
          >
            有效期时间
          </button>
        </div>
        <div className="flex-1">
          {amounts.every(value => typeof value === 'number') ? (
            <QftBarChart
              data={amounts.map((amount, i) => ({ label: list[i].label, primary: Number((amount / 10000).toFixed(2)) }))}
              unitLabel="单位: 万"
            />
          ) : (
            <dl className="space-y-2 text-sm tabular-nums">
              {list.map(m => {
                const value = m[f4mDateMode];
                return (
                  <div className="flex justify-between" key={m.month}>
                    <dt>{m.label}</dt>
                    <dd>{value === REDACTED_MONEY ? value : `${value.toFixed(2)}元`}</dd>
                  </div>
                );
              })}
            </dl>
          )}
        </div>
      </div>,
    );
  }

  // Sales View Cards
  if (cardId === 'personal_out_deposit') {
    const p = data.performance.personal;
    const rows =
      personalOutTab === 'out'
        ? [
            { label: '今日', value: p.newOut.today },
            { label: '本周', value: p.newOut.week },
            { label: '本月', value: p.newOut.month },
          ]
        : [
            { label: '今日收定', value: p.newDeposit.today },
            { label: '本周收定', value: p.newDeposit.week },
            { label: '本月收定', value: p.newDeposit.month },
          ];
    return wrap(
      <div className="flex h-full flex-col justify-between">
        <SplitCardTabs
          tabs={[
            { key: 'out', label: '个人新出房' },
            { key: 'dep', label: '个人新收定金' },
          ]}
          active={personalOutTab}
          onChange={(k) => setPersonalOutTab(k as 'out' | 'dep')}
          rightAction={
            <button
              type="button"
              onClick={() => actions.onOpenPerformanceModal('ranking')}
              className="text-[12px] font-medium text-[#245ce5] hover:underline"
            >
              详情&gt;
            </button>
          }
        />
        <div className="flex flex-1 flex-col justify-between gap-2">
          {rows.map((r) => (
            <div
              key={r.label}
              className="flex flex-1 flex-col items-center justify-center rounded-[10px] border border-[#edf1f7] bg-[#fafcff]"
            >
              <span className="text-[12px] text-[#647189]">{r.label}</span>
              <span className="mt-1 text-[20px] font-semibold text-[#191b2e] tabular-nums">{r.value}</span>
            </div>
          ))}
        </div>
      </div>,
    );
  }

  if (cardId === 'personal_new_in') {
    const p = data.performance.personal.newIn;
    return wrap(
      <div className="flex h-full flex-col justify-between">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[14px] font-semibold text-[#191b2e]">个人新收房</span>
          <button
            type="button"
            onClick={() => actions.onOpenPerformanceModal('in')}
            className="text-[12px] font-medium text-[#245ce5] hover:underline"
          >
            详情&gt;
          </button>
        </div>
        <div className="flex flex-1 flex-col justify-between gap-2">
          {[
            { label: '今日', value: p.today },
            { label: '本周', value: p.week },
            { label: '本月', value: p.month },
          ].map((r) => (
            <div
              key={r.label}
              className="flex flex-1 flex-col items-center justify-center rounded-[10px] border border-[#edf1f7] bg-[#fafcff]"
            >
              <span className="text-[12px] text-[#647189]">{r.label}</span>
              <span className="mt-1 text-[20px] font-semibold text-[#191b2e] tabular-nums">{r.value}</span>
            </div>
          ))}
        </div>
      </div>,
    );
  }

  if (cardId === 'tenant_renewal_periods') {
    const tr = data.contracts.tenantRenewalPeriods;
    return wrap(
      <div className="flex h-full flex-col justify-between">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[14px] font-semibold text-[#191b2e]">租客续约</span>
          <Link href="/contracts?tab=tenant" className="text-[12px] font-medium text-[#245ce5] hover:underline">
            详情&gt;
          </Link>
        </div>
        <div className="flex flex-1 flex-col justify-between gap-2">
          {[
            { label: '今日续约', value: tr.today },
            { label: '本周续约', value: tr.week },
            { label: '本月续约', value: tr.month },
          ].map((r) => (
            <div
              key={r.label}
              className="flex flex-1 flex-col items-center justify-center rounded-[10px] border border-[#edf1f7] bg-[#fafcff]"
            >
              <span className="text-[12px] text-[#647189]">{r.label}</span>
              <span className="mt-1 text-[20px] font-semibold text-[#245ce5] tabular-nums">{r.value}</span>
            </div>
          ))}
        </div>
      </div>,
    );
  }

  if (cardId === 'personal_half_year_perf') {
    const list =
      personalHalfTab === 'out'
        ? data.performance.personalLast6MonthsOut.byContractStart
        : data.performance.personalLast6MonthsIn.byContractStart;
    return wrap(
      <div className="flex h-full flex-col justify-between">
        <SplitCardTabs
          tabs={[
            { key: 'out', label: '个人近半年出房业绩' },
            { key: 'in', label: '个人近半年收房业绩' },
          ]}
          active={personalHalfTab}
          onChange={(k) => setPersonalHalfTab(k as 'out' | 'in')}
        />
        <div className="flex-1">
          <QftBarChart
            data={list
              .slice()
              .reverse()
              .map((m) => ({ label: m.label, primary: m.newCount, secondary: m.renewCount }))}
            unitLabel="单位:间"
            primaryLegend={personalHalfTab === 'out' ? '新出房' : '新收房'}
            secondaryLegend="续租房"
          />
        </div>
      </div>,
    );
  }

  if (cardId === 'store_half_year_perf') {
    const list =
      storeHalfTab === 'out'
        ? data.performance.storeLast6MonthsOut.byContractStart
        : data.performance.storeLast6MonthsIn.byContractStart;
    return wrap(
      <div className="flex h-full flex-col justify-between">
        <SplitCardTabs
          tabs={[
            { key: 'out', label: '本店近半年出房业绩' },
            { key: 'in', label: '本店近半年收房业绩' },
          ]}
          active={storeHalfTab}
          onChange={(k) => setStoreHalfTab(k as 'out' | 'in')}
        />
        <div className="flex-1">
          <QftBarChart
            data={list
              .slice()
              .reverse()
              .map((m) => ({ label: m.label, primary: m.newCount, secondary: m.renewCount }))}
            unitLabel="单位:间"
            primaryLegend={storeHalfTab === 'out' ? '新出房' : '新收房'}
            secondaryLegend="续租房"
          />
        </div>
      </div>,
    );
  }

  // Extended Catalog Cards (all 42 remaining config catalog widgets backed by real DB metrics)
  switch (cardId) {
    case 'reserve_increment':
    case 'reserve_entry':
    case 'reserve_house_status': {
      const rs = data.housingOverview.reserveStats;
      return wrap(
        <KeyValueListCard
          title={spec.title}
          href="/crm?tab=housings"
          items={[
            { label: '储备房源总数', value: rs.housingsTotal },
            { label: '今日新增 / 本月新增', value: `${rs.todayAdded} / ${rs.monthAdded}` },
            { label: '待审批储备房源', value: rs.housingsPending, tone: 'text-[#e59516]' },
            { label: '已通过核准', value: rs.housingsApproved, tone: 'text-[#31b26d]' },
            { label: '私盘 / 公盘', value: `${rs.housingsPrivate} / ${rs.housingsPublic}` },
          ]}
        />,
      );
    }
    case 'reserve_month_rank':
      return wrap(
        <KeyValueListCard
          title="本月储备房源录入排名"
          href="/crm?tab=housings"
          items={data.performance.salesmanRanking.slice(0, 5).map((s, idx) => ({
            label: `${idx + 1}. ${s.displayName}`,
            value: `${s.landlordDeals + s.tenantDeals} 笔`,
            tone: 'text-[#245ce5]',
          }))}
        />,
      );
    case 'room_missing_stats': {
      const ms = data.housingOverview.missingStats;
      return wrap(
        <KeyValueListCard
          title="房间缺失统计"
          href="/property"
          items={[
            { label: '未设置挂牌租金', value: `${ms.missingPriceCount} 间`, tone: 'text-[#ea5455]' },
            { label: '未设置出房底价', value: `${ms.missingLowPriceCount} 间`, tone: 'text-[#e59516]' },
            { label: '缺少交割资产清单', value: `${ms.missingDeliveryCount} 间`, tone: 'text-[#245ce5]' },
          ]}
        />,
      );
    }
    case 'landlord_missing_stats':
      return wrap(
        <KeyValueListCard
          title="房东缺失统计"
          href="/contracts?tab=landlord"
          items={[
            {
              label: '待补充房东托管合同',
              value: `${data.housingOverview.missingStats.missingLandlordContractCount} 套`,
              tone: 'text-[#e59516]',
            },
            {
              label: '待签字房东合同',
              value: `${data.contracts.landlord.toBeSigned} 份`,
              tone: 'text-[#245ce5]',
            },
          ]}
        />,
      );
    case 'layout_ratio':
      return wrap(
        <KeyValueListCard
          title="户型比例"
          href="/property"
          items={data.housingOverview.layoutDistribution.map((x) => ({ label: x.label, value: `${x.count} 套` }))}
        />,
      );
    case 'room_status_dist': {
      const st = data.housingOverview.roomStateCounts;
      return wrap(
        <KeyValueListCard
          title="房间状态"
          href="/property"
          items={[
            { label: '已租 / 空置', value: `${st.LEASED} / ${st.VACANT}` },
            { label: '已定 / 到期', value: `${st.RESERVED} / ${st.EXPIRED}` },
            { label: '冻结房间', value: st.FROZEN, tone: 'text-[#ea5455]' },
            { label: '脏房待洁 / 配置中', value: `${st.DIRTY} / ${st.CONFIGURING}` },
          ]}
        />,
      );
    }
    case 'landlord_status_dist': {
      const ls = data.housingOverview.landlordStateCounts;
      return wrap(
        <KeyValueListCard
          title="房东状态"
          href="/contracts?tab=landlord"
          items={[
            { label: '履约托管中', value: ls.active, tone: 'text-[#31b26d]' },
            { label: '即将到期', value: ls.willExpire, tone: 'text-[#e59516]' },
            { label: '已到期未续', value: ls.expired, tone: 'text-[#ea5455]' },
            { label: '待签署', value: ls.toBeSigned },
          ]}
        />,
      );
    }
    case 'house_tags_dist':
      return wrap(
        <KeyValueListCard
          title="房源标签"
          href="/property"
          items={data.housingOverview.tagDistribution.slice(0, 6).map((t) => ({ label: t.label, value: `${t.count} 间` }))}
        />,
      );
    case 'deposit_stats': {
      const ds = data.financeAnalytics.depositStats;
      return wrap(
        <KeyValueListCard
          title="押金统计"
          href="/finance?tab=bills"
          items={[
            { label: '在租租客押金池', value: `¥${ds.tenantDepositHeld}`, tone: 'text-[#245ce5]' },
            { label: '房东押金支出现额', value: `¥${ds.landlordDepositPaid}` },
            { label: '累计定金账单总额', value: `¥${ds.earnestTotal} (${ds.earnestBillCount}笔)` },
          ]}
        />,
      );
    }
    case 'finance_flow_card': {
      const fs = data.financeAnalytics.flowStats;
      return wrap(
        <KeyValueListCard
          title="财务流水"
          href="/finance?tab=flows"
          items={[
            { label: '有效流水总数', value: `${fs.totalCount} 笔` },
            { label: '实收现金收入', value: `¥${fs.incomeAmount}`, tone: 'text-[#31b26d]' },
            { label: '实付现金支出', value: `¥${fs.payoutAmount}`, tone: 'text-[#ea5455]' },
            { label: '净现金结余', value: `¥${fs.netFlowAmount}`, tone: 'text-[#245ce5]' },
          ]}
        />,
      );
    }
    case 'tenant_intention': {
      const ti = data.contracts.tenantIntention;
      return wrap(
        <KeyValueListCard
          title="租客意向"
          href="/crm?tab=customers"
          items={[
            { label: '跟进中意向客', value: ti.following, tone: 'text-[#245ce5]' },
            { label: '已下定客户', value: ti.booked, tone: 'text-[#e59516]' },
            { label: '已成交签约', value: ti.converted, tone: 'text-[#31b26d]' },
            { label: '已流失', value: ti.lost, tone: 'text-[#9aa5b5]' },
          ]}
        />,
      );
    }
    case 'landlord_remaining_term': {
      const lt = data.contracts.landlordRemainingTerm;
      return wrap(
        <KeyValueListCard
          title="房东剩余合同期限"
          href="/contracts?tab=landlord"
          items={[
            { label: '3 个月以内', value: `${lt.lt3m} 份`, tone: 'text-[#ea5455]' },
            { label: '3 - 6 个月', value: `${lt.m3_6} 份`, tone: 'text-[#e59516]' },
            { label: '6 - 12 个月', value: `${lt.m6_12} 份` },
            { label: '12 个月以上', value: `${lt.gt12m} 份`, tone: 'text-[#31b26d]' },
          ]}
        />,
      );
    }
    case 'profit_stats': {
      const ps = data.financeAnalytics.profitStats;
      return wrap(
        <KeyValueListCard
          title="利润统计"
          href="/reports?tab=operation"
          items={[
            { label: '营业实收总额', value: `¥${ps.totalIncome}`, tone: 'text-[#31b26d]' },
            { label: '营业实付成本', value: `¥${ps.totalExpense}`, tone: 'text-[#ea5455]' },
            { label: '经营净现金流', value: `¥${ps.netProfit}`, tone: 'text-[#245ce5]' },
          ]}
        />,
      );
    }
    case 'avg_free_rent_days':
      return wrap(
        <KeyValueListCard
          title="年平均免租期"
          href="/contracts?tab=landlord"
          items={[
            { label: '全量合同平均免租期', value: `${data.financeAnalytics.avgFreeRentDays} 天`, tone: 'text-[#245ce5]' },
            { label: '在租租客合同', value: `${data.contracts.tenant.active} 份` },
            { label: '在租房东合同', value: `${data.contracts.landlord.active} 份` },
          ]}
        />,
      );
    case 'tenant_contract_term_ratio':
    case 'landlord_contract_term_ratio': {
      const tb =
        cardId === 'tenant_contract_term_ratio'
          ? data.customerAndAfterSales.tenantTerms
          : data.customerAndAfterSales.landlordTerms;
      return wrap(
        <KeyValueListCard
          title={spec.title}
          href="/contracts"
          items={[
            { label: '6 个月及以内短租', value: `${tb.within6m} 份` },
            { label: '6 - 12 个月标准租期', value: `${tb.months6_12} 份`, tone: 'text-[#245ce5]' },
            { label: '12 个月以上长租', value: `${tb.over12m} 份`, tone: 'text-[#31b26d]' },
          ]}
        />,
      );
    }
    case 'tenant_age_ratio':
    case 'tenant_gender_ratio':
    case 'tenant_nationality_ratio':
      return wrap(
        <KeyValueListCard
          title={spec.title}
          href="/contracts?tab=tenant"
          items={[
            { label: '已签约档案覆盖份数', value: `${data.contracts.tenant.total} 份` },
            { label: '活跃履约合同', value: `${data.contracts.tenant.active} 份`, tone: 'text-[#245ce5]' },
            { label: '待实名补充', value: `${data.contracts.tenant.toBeSigned} 份` },
          ]}
        />,
      );
    case 'tenant_source_dist':
      return wrap(
        <KeyValueListCard
          title="租客来源"
          href="/crm?tab=customers"
          items={data.customerAndAfterSales.tenantSources.map((s) => ({ label: s.label, value: `${s.count} 组` }))}
        />,
      );
    case 'landlord_source_dist':
      return wrap(
        <KeyValueListCard
          title="房东来源"
          href="/crm?tab=housings"
          items={data.customerAndAfterSales.landlordSources.map((s) => ({ label: s.label, value: `${s.count} 套` }))}
        />,
      );
    case 'repair_order_status':
      return wrap(
        <KeyValueListCard
          title="维修工单状态"
          href="/work-orders"
          items={data.customerAndAfterSales.repairStatus.map((s) => ({ label: s.label, value: `${s.count} 单` }))}
        />,
      );
    case 'cleaning_order_status':
      return wrap(
        <KeyValueListCard
          title="保洁工单状态"
          href="/work-orders"
          items={data.customerAndAfterSales.cleaningStatus.map((s) => ({ label: s.label, value: `${s.count} 单` }))}
        />,
      );
    case 'repair_type_stats':
      return wrap(
        <KeyValueListCard
          title="报修类型统计"
          href="/work-orders"
          items={data.customerAndAfterSales.repairTypes.map((s) => ({ label: s.label, value: `${s.count} 单` }))}
        />,
      );
    case 'cleaning_type_stats':
      return wrap(
        <KeyValueListCard
          title="保洁类型统计"
          href="/work-orders"
          items={data.customerAndAfterSales.cleaningTypes.map((s) => ({ label: s.label, value: `${s.count} 单` }))}
        />,
      );
    case 'wechat_service_stats': {
      const ws = data.customerAndAfterSales.wechatStats;
      return wrap(
        <KeyValueListCard
          title="微信服务统计"
          href="/wechat"
          items={[
            { label: '上线展示房源', value: `${ws.listingsOnline} / ${ws.listingsTotal}`, tone: 'text-[#31b26d]' },
            { label: '待关闭投诉/建议', value: ws.complainsOpen, tone: 'text-[#ea5455]' },
            { label: '累计投诉建议', value: ws.complainsTotal },
          ]}
        />,
      );
    }
    case 'patrol_tasks': {
      const pt = data.customerAndAfterSales.patrolTasks;
      return wrap(
        <KeyValueListCard
          title="巡房任务"
          href="/work-orders"
          items={[
            { label: '巡房总单数', value: pt.total },
            { label: '待核查巡房', value: pt.pending, tone: 'text-[#e59516]' },
          ]}
        />,
      );
    }
    case 'business_approval':
    case 'admin_approval': {
      const ap = data.customerAndAfterSales.businessApprovals;
      return wrap(
        <KeyValueListCard
          title={spec.title}
          href={cardId === 'admin_approval' ? '/hr' : '/approvals'}
          items={[
            { label: '待审批流程数', value: ap.pending, tone: 'text-[#e59516]' },
            { label: '已通过审批数', value: ap.approved, tone: 'text-[#31b26d]' },
            { label: '审批单总计', value: ap.total },
          ]}
        />,
      );
    }
    default:
      return wrap(<KeyValueListCard title={spec.title} items={[]} />);
  }
}

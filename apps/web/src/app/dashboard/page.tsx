'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AUTH_CODES } from '@mengine/contracts';
import {
  ArrowUp,
  Briefcase,
  Check,
  ChevronDown,
  LayoutGrid,
  Lock,
  Plus,
  Trash2,
  UserCheck,
  Wallet,
} from 'lucide-react';
import { AppShell } from '@/components/app-shell';
import { useAuth } from '@/components/auth-provider';
import { apiRequest } from '@/lib/api';
import { WorkbenchCardRenderer } from '@/components/workbench/workbench-cards';
import {
  getPresetOrderForRole,
  WORKBENCH_CARD_MAP,
  type WorkbenchRoleType,
} from '@/components/workbench/workbench-catalog';
import {
  AnnouncementModal,
  CompanyPerformanceDetailModal,
  CreateCustomViewModal,
  FinanceReminderDetailModal,
  HomepageSettingsModal,
  TodoListModal,
  VacancyDetailModal,
  WorkbenchConfigModal,
} from '@/components/workbench/workbench-modals';
import type {
  HomepageSettingsData,
  ReminderTabKey,
  WorkbenchOverviewData,
  WorkbenchSavedView,
} from '@/components/workbench/workbench-types';

const ROLE_META: Record<WorkbenchRoleType, { badge: string; groupTitle: string; pillBg: string }> = {
  boss: { badge: '老板', groupTitle: '老板首页', pillBg: 'bg-[#fff2e8] text-[#d46b08] border-[#ffd8bf]' },
  finance: { badge: '财务', groupTitle: '财务首页', pillBg: 'bg-[#e6f7ff] text-[#096dd9] border-[#bae7ff]' },
  sales: { badge: '业务员', groupTitle: '业务员首页', pillBg: 'bg-[#edf8f2] text-[#216c54] border-[#bfe5d2]' },
};

const DEFAULT_HOME_SETTINGS: HomepageSettingsData = {
  financeReminderEnabled: false,
  financeReminderPositionIds: [],
  vacancyReminderEnabled: false,
  vacancyReminderPositionIds: [],
  lockScreenEnabled: false,
  lockScreenCountdownSec: 600,
  forceTodoPopupEnabled: false,
  bossDataScope: 'ALL',
  financeDataScope: 'ALL',
  salesStatsModes: ['BY_BUTLER', 'SELF_IN', 'SELF_OUT'],
  salesSeeAllExpiring: true,
};

function DashboardWorkbenchContent() {
  const { profile, hasPermission } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();

  const [activeViewKey, setActiveViewKey] = useState<string>('default_boss');
  const [roleType, setRoleType] = useState<WorkbenchRoleType>('boss');
  const [futureRecvDays, setFutureRecvDays] = useState<number>(4);
  const [futurePayDays, setFuturePayDays] = useState<number>(4);
  const [cardOrder, setCardOrder] = useState<string[]>(() => getPresetOrderForRole('boss'));

  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [createViewOpen, setCreateViewOpen] = useState(false);
  const [homeSettingsOpen, setHomeSettingsOpen] = useState(false);
  const [reminderModalTab, setReminderModalTab] = useState<ReminderTabKey | null>(null);
  const [perfModalTab, setPerfModalTab] = useState<'out' | 'in' | 'ranking' | null>(null);
  const [vacancyModalOpen, setVacancyModalOpen] = useState(false);
  const [todosModalOpen, setTodosModalOpen] = useState(false);
  const [announcementModalMode, setAnnouncementModalMode] = useState<'list' | 'create' | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [draggedCardId, setDraggedCardId] = useState<string | null>(null);
  const [showBackTop, setShowBackTop] = useState(false);
  const [isLocked, setIsLocked] = useState(false);

  const viewMenuRef = useRef<HTMLDivElement | null>(null);

  // Sync top-bar ?openHomeSettings=1 navigation trigger
  useEffect(() => {
    if (searchParams.get('openHomeSettings') === '1') {
      setHomeSettingsOpen(true);
      router.replace('/dashboard');
    }
  }, [searchParams, router]);

  useEffect(() => {
    const closeMenu = (e: MouseEvent) => {
      if (viewMenuRef.current && !viewMenuRef.current.contains(e.target as Node)) {
        setViewMenuOpen(false);
      }
    };
    window.addEventListener('click', closeMenu);
    return () => window.removeEventListener('click', closeMenu);
  }, []);

  useEffect(() => {
    const onScroll = () => setShowBackTop(window.scrollY > 260);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const { data: savedViews } = useQuery({
    queryKey: ['workbench-views', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<WorkbenchSavedView[]>('/api/v1/workbench/views')).data,
  });

  const { data: overview, isLoading } = useQuery({
    queryKey: ['workbench-overview', profile?.companyId, roleType, futureRecvDays, futurePayDays],
    enabled: Boolean(profile),
    queryFn: async () =>
      (
        await apiRequest<WorkbenchOverviewData>(
          `/api/v1/workbench/overview?role=${roleType}&futureRecvDays=${futureRecvDays}&futurePayDays=${futurePayDays}`,
        )
      ).data,
  });

  const { data: homeSettingsPayload } = useQuery({
    queryKey: ['workbench-home-settings', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () =>
      (
        await apiRequest<{
          settings: HomepageSettingsData;
          positions: Array<{ id: string; roleName: string; roleCode: string }>;
        }>('/api/v1/workbench/home-settings')
      ).data,
  });

  // Apply saved view overrides when views load or activeViewKey switches
  const selectView = useCallback(
    (viewKey: string, nextRole: WorkbenchRoleType, viewsSnapshot?: WorkbenchSavedView[]) => {
      setActiveViewKey(viewKey);
      setRoleType(nextRole);
      const list = viewsSnapshot ?? savedViews ?? [];
      const found = list.find((v) => v.viewKey === viewKey || v.id === viewKey);
      if (found) {
        const order =
          found.cardOrder?.length > 0
            ? found.cardOrder
            : found.selectedCardIds?.length > 0
              ? found.selectedCardIds
              : getPresetOrderForRole(nextRole);
        setCardOrder(order);
        setFutureRecvDays(found.futureRecvDays || 4);
        setFuturePayDays(found.futurePayDays || 4);
      } else {
        setCardOrder(getPresetOrderForRole(nextRole));
        setFutureRecvDays(4);
        setFuturePayDays(4);
      }
      setViewMenuOpen(false);
    },
    [savedViews],
  );

  // Sync currently active view on initial savedViews arrival
  useEffect(() => {
    if (!savedViews) return;
    const found = savedViews.find((v) => v.viewKey === activeViewKey || v.id === activeViewKey);
    if (found) {
      const order =
        found.cardOrder?.length > 0
          ? found.cardOrder
          : found.selectedCardIds?.length > 0
            ? found.selectedCardIds
            : getPresetOrderForRole(found.roleType);
      setCardOrder(order);
      if (found.futureRecvDays) setFutureRecvDays(found.futureRecvDays);
      if (found.futurePayDays) setFuturePayDays(found.futurePayDays);
    }
  }, [savedViews, activeViewKey]);

  // Idle lock-screen countdown (when enabled in 首页设置)
  const homeSettings = homeSettingsPayload?.settings || overview?.homeSettings || DEFAULT_HOME_SETTINGS;
  useEffect(() => {
    if (!homeSettings.lockScreenEnabled || isLocked) return;
    const timeoutMs = Math.max(30, homeSettings.lockScreenCountdownSec || 600) * 1000;
    let timer = window.setTimeout(() => setIsLocked(true), timeoutMs);
    const resetTimer = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setIsLocked(true), timeoutMs);
    };
    window.addEventListener('mousemove', resetTimer);
    window.addEventListener('keydown', resetTimer);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('mousemove', resetTimer);
      window.removeEventListener('keydown', resetTimer);
    };
  }, [homeSettings.lockScreenEnabled, homeSettings.lockScreenCountdownSec, isLocked]);

  const persistActiveView = async (
    nextOrder: string[],
    nextRecvDays = futureRecvDays,
    nextPayDays = futurePayDays,
  ) => {
    const selectedCatalogIds = nextOrder.filter(
      (id) => Boolean(WORKBENCH_CARD_MAP[id] && !WORKBENCH_CARD_MAP[id].hiddenFromCatalog),
    );
    await apiRequest(`/api/v1/workbench/views/${encodeURIComponent(activeViewKey)}`, {
      method: 'PUT',
      body: {
        roleType,
        scope: activeView?.scope || 'PERSONAL',
        selectedCardIds: selectedCatalogIds,
        cardOrder: nextOrder,
        futureRecvDays: nextRecvDays,
        futurePayDays: nextPayDays,
      },
    });
    await queryClient.invalidateQueries({ queryKey: ['workbench-views'] });
  };

  const handleApplyCatalogSelection = async (nextSelectedCatalogIds: string[]) => {
    // Preserve existing order of retained cards, insert banner for default views if missing, append newly added cards
    const nextSet = new Set(nextSelectedCatalogIds);
    const kept = cardOrder.filter((id) => id === 'home_banner' || nextSet.has(id));
    const keptSet = new Set(kept);
    const added = nextSelectedCatalogIds.filter((id) => !keptSet.has(id));
    const nextOrder = [...kept, ...added];
    setCardOrder(nextOrder);
    await persistActiveView(nextOrder);
    setStatusNotice(`已更新当前工作台指标布局（共启用 ${nextSelectedCatalogIds.length} 张卡片）`);
  };

  const handleRemoveCard = async (cardId: string) => {
    const nextOrder = cardOrder.filter((id) => id !== cardId);
    setCardOrder(nextOrder);
    await persistActiveView(nextOrder);
  };

  const handleDropCard = async (targetCardId: string) => {
    if (!draggedCardId || draggedCardId === targetCardId) return;
    const fromIdx = cardOrder.indexOf(draggedCardId);
    const toIdx = cardOrder.indexOf(targetCardId);
    if (fromIdx === -1 || toIdx === -1) return;
    const nextOrder = [...cardOrder];
    const [moved] = nextOrder.splice(fromIdx, 1);
    nextOrder.splice(toIdx, 0, moved);
    setDraggedCardId(null);
    setCardOrder(nextOrder);
    await persistActiveView(nextOrder);
  };

  const customPersonalViews = useMemo(
    () => (savedViews || []).filter((v) => !v.viewKey.startsWith('default_') && v.scope === 'PERSONAL'),
    [savedViews],
  );
  const companyViews = useMemo(
    () => (savedViews || []).filter((v) => !v.viewKey.startsWith('default_') && v.scope === 'COMPANY'),
    [savedViews],
  );
  const activeView = useMemo(
    () => (savedViews || []).find((v) => v.viewKey === activeViewKey || v.id === activeViewKey),
    [savedViews, activeViewKey],
  );

  const activeViewLabel = activeView?.viewName || '默认视图';
  const roleBadgeMeta = ROLE_META[roleType];

  const refreshWorkbench = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['workbench-overview'] }),
      queryClient.invalidateQueries({ queryKey: ['workbench-views'] }),
      queryClient.invalidateQueries({ queryKey: ['workbench-home-settings'] }),
      queryClient.invalidateQueries({ queryKey: ['audit-alerts'] }),
    ]);
  };

  return (
    <AppShell>
      <div className="space-y-3">
        <h1 className="sr-only">工作台</h1>

        {/* QFT Workbench Top Control Strip */}
        <div className="flex flex-wrap items-center gap-2">
            {/* Role + View Dropdown Switcher */}
            <div ref={viewMenuRef} className="relative">
              <button
                type="button"
                aria-label="切换工作台视图"
                onClick={(e) => {
                  e.stopPropagation();
                  setViewMenuOpen((v) => !v);
                }}
                className="inline-flex h-[34px] items-center gap-2 rounded-[8px] border border-[#dce4ec] bg-white px-2.5 text-[13px] transition hover:border-[#3b70f6]"
              >
                <span className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${roleBadgeMeta.pillBg}`}>
                  {roleBadgeMeta.badge}
                </span>
                <span className="font-medium text-[#191b2e]">{activeViewLabel}</span>
                <ChevronDown className="h-3.5 w-3.5 text-[#7a8699]" />
              </button>

              {viewMenuOpen && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="absolute left-0 top-10 z-40 w-[300px] rounded-[12px] border border-[#dce4ec] bg-white p-3 shadow-2xl"
                >
                  {/* Boss */}
                  <div className="mb-2.5">
                    <div className="mb-1 text-[12px] font-semibold text-[#191b2e]">老板首页</div>
                    <button
                      type="button"
                      onClick={() => selectView('default_boss', 'boss')}
                      className={`flex w-full items-center justify-between rounded-[8px] border px-3 py-2 text-[12.5px] transition ${
                        activeViewKey === 'default_boss'
                          ? 'border-[#3b70f6] bg-[#f7faff] font-medium text-[#245ce5]'
                          : 'border-[#edf1f7] bg-white text-[#4f5368] hover:border-[#c7d3e3]'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2">
                        <UserCheck className="h-3.5 w-3.5 text-[#526077]" />
                        默认视图
                      </span>
                      {activeViewKey === 'default_boss' && <Check className="h-3.5 w-3.5 text-[#245ce5]" />}
                    </button>
                  </div>

                  {/* Finance */}
                  <div className="mb-2.5">
                    <div className="mb-1 text-[12px] font-semibold text-[#191b2e]">财务首页</div>
                    <button
                      type="button"
                      onClick={() => selectView('default_finance', 'finance')}
                      className={`flex w-full items-center justify-between rounded-[8px] border px-3 py-2 text-[12.5px] transition ${
                        activeViewKey === 'default_finance'
                          ? 'border-[#3b70f6] bg-[#f7faff] font-medium text-[#245ce5]'
                          : 'border-[#edf1f7] bg-white text-[#4f5368] hover:border-[#c7d3e3]'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2">
                        <Wallet className="h-3.5 w-3.5 text-[#526077]" />
                        默认视图
                      </span>
                      {activeViewKey === 'default_finance' && <Check className="h-3.5 w-3.5 text-[#245ce5]" />}
                    </button>
                  </div>

                  {/* Sales */}
                  <div className="mb-2.5">
                    <div className="mb-1 text-[12px] font-semibold text-[#191b2e]">业务员首页</div>
                    <button
                      type="button"
                      onClick={() => selectView('default_sales', 'sales')}
                      className={`flex w-full items-center justify-between rounded-[8px] border px-3 py-2 text-[12.5px] transition ${
                        activeViewKey === 'default_sales'
                          ? 'border-[#3b70f6] bg-[#f7faff] font-medium text-[#245ce5]'
                          : 'border-[#edf1f7] bg-white text-[#4f5368] hover:border-[#c7d3e3]'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2">
                        <Briefcase className="h-3.5 w-3.5 text-[#526077]" />
                        默认视图
                      </span>
                      {activeViewKey === 'default_sales' && <Check className="h-3.5 w-3.5 text-[#245ce5]" />}
                    </button>
                  </div>

                  {/* Personal custom views */}
                  {customPersonalViews.length > 0 && (
                    <div className="mb-2.5 space-y-1">
                      <div className="mb-1 text-[12px] font-semibold text-[#191b2e]">我的自定义视图</div>
                      {customPersonalViews.map((v) => (
                        <div
                          key={v.id}
                          className={`flex items-center justify-between rounded-[8px] border px-3 py-1.5 text-[12px] ${
                            activeViewKey === v.id
                              ? 'border-[#3b70f6] bg-[#f7faff] text-[#245ce5]'
                              : 'border-[#edf1f7] text-[#4f5368]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => selectView(v.id, v.roleType)}
                            className="flex-1 truncate text-left font-medium"
                          >
                            {v.viewName}
                          </button>
                          <button
                            type="button"
                            aria-label={`删除视图 ${v.viewName}`}
                            onClick={async () => {
                              await apiRequest(`/api/v1/workbench/views/${v.id}`, { method: 'DELETE' });
                              if (activeViewKey === v.id) selectView('default_boss', 'boss');
                              await queryClient.invalidateQueries({ queryKey: ['workbench-views'] });
                            }}
                            className="ml-2 text-[#9aa5b5] hover:text-[#ea5455]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Company views */}
                  <div className="mb-3 space-y-1">
                    <div className="mb-1 text-[12px] font-semibold text-[#191b2e]">公司视图</div>
                    {companyViews.length === 0 ? (
                      <div className="rounded-[8px] border border-dashed border-[#edf1f7] py-2 text-center text-[11px] text-[#9aa5b5]">
                        暂无公司共享视图
                      </div>
                    ) : (
                      companyViews.map((v) => (
                        <div
                          key={v.id}
                          className={`flex items-center justify-between rounded-[8px] border px-3 py-1.5 text-[12px] ${
                            activeViewKey === v.id
                              ? 'border-[#3b70f6] bg-[#f7faff] text-[#245ce5]'
                              : 'border-[#edf1f7] text-[#4f5368]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => selectView(v.id, v.roleType)}
                            className="flex-1 truncate text-left font-medium"
                          >
                            {v.viewName}
                          </button>
                          <button
                            type="button"
                            aria-label={`删除公司视图 ${v.viewName}`}
                            onClick={async () => {
                              await apiRequest(`/api/v1/workbench/views/${v.id}`, { method: 'DELETE' });
                              if (activeViewKey === v.id) selectView('default_boss', 'boss');
                              await queryClient.invalidateQueries({ queryKey: ['workbench-views'] });
                            }}
                            className="ml-2 text-[#9aa5b5] hover:text-[#ea5455]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setViewMenuOpen(false);
                      setCreateViewOpen(true);
                    }}
                    className="flex w-full items-center justify-center gap-1 rounded-[8px] border border-[#dce4ec] bg-white py-2 text-[12.5px] font-medium text-[#245ce5] transition hover:border-[#3b70f6] hover:bg-[#f7faff]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    创建自定义视图
                  </button>
                </div>
              )}
            </div>

            {/* Config Button */}
            <button
              type="button"
              onClick={() => setConfigOpen(true)}
              className="inline-flex h-[34px] items-center gap-1.5 rounded-[8px] border border-[#dce4ec] bg-white px-3 text-[12.5px] font-medium text-[#3b4459] transition hover:border-[#3b70f6]/40 hover:text-[#245ce5]"
            >
              <LayoutGrid className="h-3.5 w-3.5 text-[#526077]" />
              配置
            </button>
        </div>

        {statusNotice && (
          <div className="mw-toast-enter flex items-center justify-between rounded-[10px] border border-[#bfe5d2] bg-[#edf8f2] px-4 py-2 text-[12px] text-[#216c54]">
            <span>{statusNotice}</span>
            <button type="button" onClick={() => setStatusNotice(null)} className="hover:underline">
              关闭
            </button>
          </div>
        )}

        {/* 24-Column QFT Grid */}
        {isLoading || !overview ? (
          <div className="grid grid-cols-12 gap-3 lg:[grid-template-columns:repeat(24,minmax(0,1fr))]">
            {Array.from({ length: 7 }).map((_, i) => (
              <div
                key={i}
                className={`${i === 6 ? 'col-span-12 lg:col-span-6' : 'col-span-6 lg:col-span-3'} h-[116px] animate-pulse rounded-[12px] bg-white/80`}
              />
            ))}
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={`r2-${i}`} className="col-span-12 h-[354px] animate-pulse rounded-[12px] bg-white/80 lg:col-span-6" />
            ))}
          </div>
        ) : cardOrder.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-[14px] border border-dashed border-[#dce4ec] bg-white p-14 text-center">
            <LayoutGrid className="h-10 w-10 text-[#9db4d8]" />
            <div className="mt-3 text-[15px] font-semibold text-[#191b2e]">当前视图未配置卡片</div>
            <p className="mt-1 text-[12px] text-[#647189]">点击「配置」选择需要展示的数据统计与经营分析模块</p>
            <button
              type="button"
              onClick={() => setConfigOpen(true)}
              className="mw-btn-primary mt-4 px-5 py-2 text-[12.5px] font-medium"
            >
              立即配置指标
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-12 gap-3 lg:[grid-template-columns:repeat(24,minmax(0,1fr))]">
            {cardOrder.map((cardId) => (
              <WorkbenchCardRenderer
                key={cardId}
                cardId={cardId}
                data={overview}
                actions={{
                  futureRecvDays,
                  futurePayDays,
                  onChangeFutureRecvDays: (d) => {
                    setFutureRecvDays(d);
                    void persistActiveView(cardOrder, d, futurePayDays);
                  },
                  onChangeFuturePayDays: (d) => {
                    setFuturePayDays(d);
                    void persistActiveView(cardOrder, futureRecvDays, d);
                  },
                  onRemoveCard: (id) => void handleRemoveCard(id),
                  onOpenReminderModal: (tab) => setReminderModalTab(tab),
                  onOpenPerformanceModal: (tab) => setPerfModalTab(tab),
                  onOpenVacancyModal: () => setVacancyModalOpen(true),
                  onOpenTodosModal: () => setTodosModalOpen(true),
                  onOpenAnnouncementsModal: (mode) => setAnnouncementModalMode(mode),
                }}
                draggableProps={{
                  draggable: cardId !== 'home_banner',
                  onDragStart: () => setDraggedCardId(cardId),
                  onDragOver: (e) => e.preventDefault(),
                  onDrop: () => void handleDropCard(cardId),
                }}
              />
            ))}
          </div>
        )}

        {/* Back to Top Floating Button */}
        {showBackTop && (
          <button
            type="button"
            aria-label="返回顶部"
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            className="fixed bottom-12 right-6 z-30 flex h-10 w-10 items-center justify-center rounded-full border border-[#dce4ec] bg-white text-[#526077] shadow-lg transition hover:border-[#245ce5] hover:text-[#245ce5]"
          >
            <ArrowUp className="h-4 w-4" />
          </button>
        )}

        {/* Lock Screen Overlay when 首页倒计时 enabled */}
        {isLocked && (
          <div className="fixed inset-0 z-[70] flex flex-col items-center justify-center bg-[#10182b]/75 backdrop-blur-md">
            <div className="rounded-[18px] bg-white p-8 text-center shadow-2xl">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#edf3ff] text-[#245ce5]">
                <Lock className="h-6 w-6" />
              </div>
              <h3 className="mt-4 text-[16px] font-semibold text-[#191b2e]">工作台已开启安全锁屏</h3>
              <p className="mt-1 text-[12px] text-[#647189]">
                依据「首页设置 → 首页倒计时」规则，长期无操作已自动遮罩经营数据
              </p>
              <button
                type="button"
                onClick={() => setIsLocked(false)}
                className="mw-btn-primary mt-5 px-6 py-2 text-[13px] font-medium"
              >
                解锁返回工作台
              </button>
            </div>
          </div>
        )}

        {/* Modals */}
        <WorkbenchConfigModal
          open={configOpen}
          initialSelectedIds={cardOrder}
          onClose={() => setConfigOpen(false)}
          onApply={handleApplyCatalogSelection}
        />

        <HomepageSettingsModal
          open={homeSettingsOpen}
          initialSettings={homeSettings}
          positions={homeSettingsPayload?.positions || []}
          onClose={() => setHomeSettingsOpen(false)}
          onSave={async (next) => {
            await apiRequest('/api/v1/workbench/home-settings', {
              method: 'PUT',
              body: next,
            });
            setStatusNotice('已保存「首页设置」配置，数据可见口径即时生效');
            await refreshWorkbench();
          }}
        />

        {overview && (
          <>
            <FinanceReminderDetailModal
              open={Boolean(reminderModalTab)}
              initialTab={reminderModalTab || 'dueRecv'}
              data={overview}
              onClose={() => setReminderModalTab(null)}
            />
            <CompanyPerformanceDetailModal
              open={Boolean(perfModalTab)}
              initialTab={perfModalTab || 'out'}
              data={overview}
              onClose={() => setPerfModalTab(null)}
            />
            <VacancyDetailModal
              open={vacancyModalOpen}
              data={overview}
              onClose={() => setVacancyModalOpen(false)}
            />
            <TodoListModal
              open={todosModalOpen}
              todos={overview.todos}
              canWriteRoomMemos={hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE)}
              onClose={() => setTodosModalOpen(false)}
              onMarkRead={async (id, source) => {
                await apiRequest(`/api/v1/workbench/todos/${id}/read?source=${source}`, { method: 'POST' });
                await refreshWorkbench();
              }}
              onDeleteTodo={async (id, source) => {
                await apiRequest(`/api/v1/workbench/todos/${id}?source=${source}`, { method: 'DELETE' });
                await refreshWorkbench();
              }}
            />
            <AnnouncementModal
              open={Boolean(announcementModalMode)}
              initialMode={announcementModalMode || 'list'}
              announcements={overview.announcements}
              onClose={() => setAnnouncementModalMode(null)}
              onCreate={async (input) => {
                await apiRequest('/api/v1/workbench/announcements', {
                  method: 'POST',
                  body: input,
                });
                setStatusNotice('已发布系统公告');
                await refreshWorkbench();
              }}
              onDelete={async (id) => {
                await apiRequest(`/api/v1/workbench/announcements/${id}`, { method: 'DELETE' });
                setStatusNotice('已删除系统公告');
                await refreshWorkbench();
              }}
            />
          </>
        )}

        <CreateCustomViewModal
          open={createViewOpen}
          onClose={() => setCreateViewOpen(false)}
          onCreate={async ({ viewName, roleType: nextRole, scope }) => {
            const preset = getPresetOrderForRole(nextRole);
            const res = await apiRequest<WorkbenchSavedView>('/api/v1/workbench/views', {
              method: 'POST',
              body: {
                viewName,
                roleType: nextRole,
                scope,
                selectedCardIds: preset.filter((id) => WORKBENCH_CARD_MAP[id] && !WORKBENCH_CARD_MAP[id].hiddenFromCatalog),
                cardOrder: preset,
                futureRecvDays: 4,
                futurePayDays: 4,
              },
            });
            await queryClient.invalidateQueries({ queryKey: ['workbench-views'] });
            setActiveViewKey(res.data.id);
            setRoleType(nextRole);
            setCardOrder(preset);
            setStatusNotice(`已创建并切换至自定义视图「${viewName}」`);
          }}
        />
      </div>
    </AppShell>
  );
}

export default function DashboardPage() {
  return (
    <Suspense
      fallback={
        <AppShell>
          <div className="p-8 text-center text-[13px] text-[#647189]">正在加载工作台...</div>
        </AppShell>
      }
    >
      <DashboardWorkbenchContent />
    </Suspense>
  );
}

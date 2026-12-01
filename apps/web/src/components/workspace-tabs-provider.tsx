'use client';

import React, { Suspense, createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from './auth-provider';

export interface WorkspaceTab {
  key: string;
  title: string;
  href: string;
  pinned?: boolean;
  system?: boolean;
}

const HOME_TAB: WorkspaceTab = {
  key: '/dashboard',
  title: '工作台',
  href: '/dashboard',
  system: true,
  pinned: true,
};

export function resolveTabForRoute(pathname: string, sp: URLSearchParams): WorkspaceTab | null {
  if (!pathname || pathname === '/' || pathname.startsWith('/login')) {
    return null;
  }
  if (pathname === '/dashboard') {
    return HOME_TAB;
  }
  if (pathname === '/wallet') {
    return { key: '/wallet', title: '钱包账户', href: '/wallet' };
  }
  if (pathname.startsWith('/renting/exclusive-house')) {
    return { key: '/renting/exclusive-house', title: '整租管理', href: '/renting/exclusive-house' };
  }
  if (pathname.startsWith('/renting/centralized-house')) {
    return { key: '/renting/centralized-house', title: '集中管理', href: '/renting/centralized-house' };
  }
  if (pathname.startsWith('/renting/shared-house')) {
    return { key: '/renting/shared-house', title: '合租管理', href: '/renting/shared-house' };
  }
  if (pathname.startsWith('/property-verify')) {
    return { key: '/property-verify', title: '批量核验', href: '/property-verify' };
  }
  if (pathname.startsWith('/property')) {
    const mode = sp.get('mode');
    if (mode === 'WHOLE') return { key: '/renting/exclusive-house', title: '整租管理', href: '/renting/exclusive-house' };
    if (mode === 'CENTRALIZED') {
      return { key: '/renting/centralized-house', title: '集中管理', href: '/renting/centralized-house' };
    }
    return { key: '/renting/shared-house', title: '合租管理', href: '/renting/shared-house' };
  }
  if (pathname.startsWith('/crm')) {
    const tab = sp.get('tab');
    if (tab === 'customers') return { key: '/crm?tab=customers', title: '储备客源', href: '/crm?tab=customers' };
    return { key: '/crm?tab=housings', title: '储备房源', href: '/crm?tab=housings' };
  }
  if (pathname.startsWith('/work-orders')) {
    return { key: '/work-orders', title: '维修保洁', href: '/work-orders' };
  }
  if (pathname.startsWith('/iot')) {
    return { key: '/iot', title: '智能硬件', href: '/iot' };
  }
  if (pathname.startsWith('/patrol')) {
    return { key: '/patrol', title: '巡房管理', href: '/patrol' };
  }
  if (pathname.startsWith('/hotel-orders')) {
    return { key: '/hotel-orders', title: '酒店订单', href: '/hotel-orders' };
  }
  if (pathname.startsWith('/decorate-report')) {
    return { key: '/decorate-report', title: '装修报表', href: '/decorate-report' };
  }
  if (pathname.startsWith('/suppliers')) {
    return { key: '/suppliers', title: '供应商', href: '/suppliers' };
  }
  if (pathname.startsWith('/assets')) {
    return { key: '/assets', title: '资产管理', href: '/assets' };
  }
  if (pathname.startsWith('/finance')) {
    const tab = sp.get('tab');
    const map: Record<string, string> = {
      bills: '流水账',
      unposted: '未出纳财务',
      flows: '流水账',
      reversals: '冲红流水',
      arrears: '欠款统计',
      plan: '收支计划',
      payouts: '代付管理',
      wallets: '开票管理',
    };
    const resolved = tab && map[tab] ? tab : 'bills';
    return {
      key: `/finance?tab=${resolved}`,
      title: map[resolved] || '流水账',
      href: `/finance?tab=${resolved}`,
    };
  }
  if (pathname.startsWith('/approvals')) {
    const tab = sp.get('tab');
    const map: Record<string, string> = {
      business: '业务审批',
      reserve: '储备审批',
      applications: '申请管理',
      todos: '我的待办',
    };
    const resolved = tab && map[tab] ? tab : 'business';
    return {
      key: `/approvals?tab=${resolved}`,
      title: map[resolved] || '业务审批',
      href: `/approvals?tab=${resolved}`,
    };
  }
  if (pathname.startsWith('/contracts')) {
    const tab = sp.get('tab');
    const map: Record<string, string> = {
      tenant: '租客合同',
      landlord: '房东合同',
      enterprise: '企业合同',
      templates: '电子合同模板',
    };
    const resolved = tab && map[tab] ? tab : 'tenant';
    return {
      key: `/contracts?tab=${resolved}`,
      title: map[resolved] || '租客合同',
      href: `/contracts?tab=${resolved}`,
    };
  }
  if (pathname.startsWith('/hr')) {
    const tab = sp.get('tab');
    const map: Record<string, string> = {
      staff: '人事管理',
      payroll: '薪资管理',
      attendance: '考勤管理',
      duties: '工作职责',
      outings: '出门管理',
      warehouse: '库房管理',
    };
    const resolved = tab && map[tab] ? tab : 'staff';
    return {
      key: `/hr?tab=${resolved}`,
      title: map[resolved] || '人事管理',
      href: `/hr?tab=${resolved}`,
    };
  }
  if (pathname.startsWith('/wechat')) {
    const tab = sp.get('tab');
    const map: Record<string, string> = {
      repair: '微信报修',
      complain: '投诉建议',
      viewing: '预约看房',
      checkout: '退房转租',
      announcements: '微信公告',
      payments: '微信收款',
      landlord_feedback: '房东反馈',
      landlord_join: '房东加盟',
      reviews: '评价管理',
      listings: '微信发房',
    };
    const resolved = tab && map[tab] ? tab : 'repair';
    return {
      key: `/wechat?tab=${resolved}`,
      title: map[resolved] || '微信报修',
      href: `/wechat?tab=${resolved}`,
    };
  }
  if (pathname.startsWith('/marketing')) {
    const tab = sp.get('tab');
    const map: Record<string, string> = {
      coupons: '代金券',
      promotion: '房源推广',
      chufangtong: '出房通',
      tenant58: '58 租客',
      wechat_house: '微信发房',
      supervision: '资金监管',
    };
    const resolved = tab && map[tab] ? tab : 'coupons';
    return {
      key: `/marketing?tab=${resolved}`,
      title: map[resolved] || '代金券',
      href: `/marketing?tab=${resolved}`,
    };
  }
  if (pathname.startsWith('/business')) {
    const tab = sp.get('tab');
    const map: Record<string, string> = {
      online_store: '在线商城',
      recharge: '充值缴费',
      app_market: '应用市场',
    };
    const resolved = tab && map[tab] ? tab : 'online_store';
    return {
      key: `/business?tab=${resolved}`,
      title: map[resolved] || '在线商城',
      href: `/business?tab=${resolved}`,
    };
  }
  if (pathname.startsWith('/reports')) {
    const tab = sp.get('tab');
    const map: Record<string, string> = {
      operation: '运营统计',
      performance: '业绩报表',
      finance: '财务报表',
      checkout: '退房报表',
    };
    const resolved = tab && map[tab] ? tab : 'operation';
    return {
      key: `/reports?tab=${resolved}`,
      title: map[resolved] || '运营统计',
      href: `/reports?tab=${resolved}`,
    };
  }
  if (pathname.startsWith('/settings')) {
    const rawTab = sp.get('tab');
    const tab = rawTab === 'org' ? 'stores' : rawTab;
    const map: Record<string, string> = {
      stores: '店面设置',
      rbac: '员工授权',
      dict: '字典设置',
      contract: '合同设置',
      sms: '短信设置',
      wechat: '微信设置',
      payment: '支付设置',
      recycle: '回收站',
      blacklist: '黑名单',
      rules: '业态默认规则',
      quotas: '账号配额',
    };
    const resolved = tab && map[tab] ? tab : 'stores';
    return {
      key: `/settings?tab=${resolved}`,
      title: map[resolved] || '店面设置',
      href: `/settings?tab=${resolved}`,
    };
  }
  return { key: pathname, title: '工作区', href: pathname };
}

function normalizeTabOrder(list: WorkspaceTab[]): WorkspaceTab[] {
  const dedup = new Map<string, WorkspaceTab>();
  dedup.set(HOME_TAB.key, HOME_TAB);
  for (const t of list) {
    if (!t.key || t.key === HOME_TAB.key) continue;
    dedup.set(t.key, { ...t, system: false });
  }
  const all = Array.from(dedup.values());
  const home = all.filter((t) => t.system);
  const pinned = all.filter((t) => !t.system && t.pinned);
  const normal = all.filter((t) => !t.system && !t.pinned);
  return [...home, ...pinned, ...normal];
}

interface WorkspaceTabsContextValue {
  tabs: WorkspaceTab[];
  activeKey: string;
  openTab: (href: string, title?: string) => void;
  closeTab: (key: string) => void;
  togglePinTab: (key: string) => void;
  closeOtherTabs: (key: string) => void;
  closeRightTabs: (key: string) => void;
  closeAllTabs: () => void;
}

const WorkspaceTabsContext = createContext<WorkspaceTabsContextValue | null>(null);

function WorkspaceRouteTracker({ onRouteVisit }: { onRouteVisit: (tab: WorkspaceTab) => void }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  useEffect(() => {
    const resolved = resolveTabForRoute(pathname, searchParams);
    if (resolved) {
      onRouteVisit(resolved);
    }
  }, [pathname, searchParams, onRouteVisit]);

  return null;
}

export function WorkspaceTabsProvider({ children }: { children: React.ReactNode }) {
  const { profile } = useAuth();
  const router = useRouter();
  const [tabs, setTabs] = useState<WorkspaceTab[]>([HOME_TAB]);
  const [activeKey, setActiveKey] = useState<string>(HOME_TAB.key);

  const storageKey = `mw_qft_tabs_${profile?.companyId || 'default'}`;

  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as WorkspaceTab[];
        if (Array.isArray(parsed)) {
          setTabs(normalizeTabOrder(parsed));
          return;
        }
      }
    } catch {
      // ignore malformed cache
    }
    setTabs([HOME_TAB]);
  }, [storageKey]);

  const persistTabs = useCallback(
    (next: WorkspaceTab[]) => {
      try {
        window.sessionStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
    },
    [storageKey],
  );

  const registerVisit = useCallback(
    (resolved: WorkspaceTab) => {
      setActiveKey(resolved.key);
      setTabs((prev) => {
        const existing = prev.find((t) => t.key === resolved.key);
        if (existing) {
          if (existing.href === resolved.href && existing.title === resolved.title) {
            return prev;
          }
          const updated = normalizeTabOrder(
            prev.map((t) => (t.key === resolved.key ? { ...t, href: resolved.href, title: resolved.title } : t)),
          );
          persistTabs(updated);
          return updated;
        }
        const added = normalizeTabOrder([...prev, resolved]);
        persistTabs(added);
        return added;
      });
    },
    [persistTabs],
  );

  const openTab = useCallback(
    (href: string, title?: string) => {
      if (title) {
        setTabs((prev) => {
          const exists = prev.find((t) => t.href === href);
          if (exists) return prev;
          const next = normalizeTabOrder([...prev, { key: href, title, href }]);
          persistTabs(next);
          return next;
        });
      }
      router.push(href);
    },
    [persistTabs, router],
  );

  const closeTab = useCallback(
    (key: string) => {
      if (key === HOME_TAB.key) return;
      const idx = tabs.findIndex((t) => t.key === key);
      if (idx === -1) return;
      const next = normalizeTabOrder(tabs.filter((t) => t.key !== key));
      persistTabs(next);
      setTabs(next);
      if (activeKey === key) {
        const neighbor = next[Math.min(idx, next.length - 1)] || HOME_TAB;
        router.push(neighbor.href);
      }
    },
    [activeKey, persistTabs, router, tabs],
  );

  const togglePinTab = useCallback(
    (key: string) => {
      if (key === HOME_TAB.key) return;
      setTabs((prev) => {
        const next = normalizeTabOrder(
          prev.map((t) => (t.key === key ? { ...t, pinned: !t.pinned } : t)),
        );
        persistTabs(next);
        return next;
      });
    },
    [persistTabs],
  );

  const closeOtherTabs = useCallback(
    (key: string) => {
      const next = normalizeTabOrder(
        tabs.filter((t) => t.system || t.pinned || t.key === key),
      );
      persistTabs(next);
      setTabs(next);
      const target = next.find((t) => t.key === key);
      if (activeKey !== key && target) {
        router.push(target.href);
      }
    },
    [activeKey, persistTabs, router, tabs],
  );

  const closeRightTabs = useCallback(
    (key: string) => {
      const idx = tabs.findIndex((t) => t.key === key);
      if (idx === -1) return;
      const removedKeys = new Set<string>();
      const next = normalizeTabOrder(
        tabs.filter((t, i) => {
          if (i <= idx || t.system || t.pinned) return true;
          removedKeys.add(t.key);
          return false;
        }),
      );
      persistTabs(next);
      setTabs(next);
      if (removedKeys.has(activeKey)) {
        router.push(tabs[idx]?.href || HOME_TAB.href);
      }
    },
    [activeKey, persistTabs, router, tabs],
  );

  const closeAllTabs = useCallback(() => {
    const next = normalizeTabOrder(tabs.filter((t) => t.system));
    persistTabs(next);
    setTabs(next);
    if (activeKey !== HOME_TAB.key) {
      router.push(HOME_TAB.href);
    }
  }, [activeKey, persistTabs, router, tabs]);

  const value = useMemo<WorkspaceTabsContextValue>(
    () => ({
      tabs,
      activeKey,
      openTab,
      closeTab,
      togglePinTab,
      closeOtherTabs,
      closeRightTabs,
      closeAllTabs,
    }),
    [
      tabs,
      activeKey,
      openTab,
      closeTab,
      togglePinTab,
      closeOtherTabs,
      closeRightTabs,
      closeAllTabs,
    ],
  );

  return (
    <WorkspaceTabsContext.Provider value={value}>
      <Suspense fallback={null}>
        <WorkspaceRouteTracker onRouteVisit={registerVisit} />
      </Suspense>
      {children}
    </WorkspaceTabsContext.Provider>
  );
}

export function useWorkspaceTabs() {
  const ctx = useContext(WorkspaceTabsContext);
  if (!ctx) {
    throw new Error('useWorkspaceTabs must be used inside WorkspaceTabsProvider');
  }
  return ctx;
}

'use client';

import React, { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BarChart3,
  Bell,
  Building2,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  FileText,
  Headphones,
  HelpCircle,
  Home,
  LogOut,
  Megaphone,
  MessageSquare,
  Pin,
  QrCode,
  Settings,
  Store,
  Users,
  Wallet,
  Workflow,
  X,
} from 'lucide-react';
import { AUTH_CODES } from '@mengine/contracts';
import { apiRequest } from '@/lib/api';
import { AUDIT_ALERT_TYPE_LABELS, DATA_RANGE_LABELS } from '@/lib/labels';
import { useAuth } from './auth-provider';
import { useWorkspaceTabs } from './workspace-tabs-provider';
import { MengineLogo } from '@/components/mengine-logo';
import { MwSelect } from '@/components/mw-select';
import { QftDetailModal } from './qft-detail-modal';
import { StoreCitySwitcher } from './store-city-switcher';
import { WorkspaceFooter } from './workspace/workspace-footer';
import { WorkspaceNavigation, type WorkspaceModule } from './workspace/workspace-navigation';
import { canShowLeaseModule, patrolMenuSubItems } from './patrol/patrol-nav';
import { QFT_HELP_CHANGELOG_URL, QFT_HELP_DIRECTORY_URL, QFT_HELP_MENU_ITEMS } from './qft/qft-rent-shell-config';

interface AuditAlertItem {
  id: string;
  alertType: string;
  severity: string;
  entityType: string;
  entityId: string;
  summaryText: string;
  amountInvolved: string | null;
  isAcknowledged: boolean;
  createdAt: string;
}

function AppShellInner({ children }: { children: React.ReactNode }) {
  const { profile, loading, switchingCompany, switchCompany, logout, loggingOut, logoutError, hasPermission } = useAuth();
  const {
    tabs,
    activeKey,
    closeTab,
    togglePinTab,
    closeOtherTabs,
    closeRightTabs,
    closeAllTabs,
  } = useWorkspaceTabs();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const router = useRouter();
  const queryClient = useQueryClient();

  const [alertDrawerOpen, setAlertDrawerOpen] = useState(false);
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [qrSaveNotice, setQrSaveNotice] = useState<string | null>(null);
  const [walletMenuOpen, setWalletMenuOpen] = useState(false);
  const [helpMenuOpen, setHelpMenuOpen] = useState(false);
  const [complaintDialogOpen, setComplaintDialogOpen] = useState(false);
  const [tabActionsOpen, setTabActionsOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ key: string; x: number; y: number } | null>(null);
  const tabStripRef = useRef<HTMLDivElement | null>(null);

  const handleLogout = async () => {
    if (loggingOut) return;
    try {
      const loggedOut = await logout();
      if (loggedOut) {
        router.push('/login');
      } else {
        setUserMenuOpen(false);
      }
    } catch {
      // AuthProvider 保存退出错误，顶栏随会话重新挂载后也能显示。
    }
  };

  useEffect(() => {
    if (logoutError) setUserMenuOpen(true);
  }, [logoutError]);

  useEffect(() => {
    const strip = tabStripRef.current;
    if (!strip || !activeKey) return;
    const activeEl = strip.querySelector(`[data-tab-key="${CSS.escape(activeKey)}"]`) as HTMLElement | null;
    activeEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
  }, [activeKey, tabs.length]);

  useEffect(() => {
    if (!loading && !profile) {
      router.replace('/login');
    }
  }, [loading, profile, router]);

  useEffect(() => {
    const closePopovers = () => {
      setContextMenu(null);
      setTabActionsOpen(false);
      setUserMenuOpen(false);
      setWalletMenuOpen(false);
      setHelpMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closePopovers();
    };
    window.addEventListener('click', closePopovers);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', closePopovers);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const canAckAlerts = hasPermission(AUTH_CODES.APPROVAL_AUDIT_ALERT_ACK);
  const { data: alerts } = useQuery({
    queryKey: ['audit-alerts', profile?.companyId],
    enabled: Boolean(profile && canAckAlerts),
    queryFn: async () => (await apiRequest<AuditAlertItem[]>('/api/v1/audit-alerts?isAcknowledged=false')).data,
  });

  const rawModules: WorkspaceModule[] = [
    {
      key: 'dashboard',
      label: '工作台',
      shortLabel: '工作台',
      icon: Home,
      defaultHref: '/dashboard',
      show: true,
      matchPath: (p) => p.startsWith('/dashboard'),
      subItems: [],
    },
    {
      key: 'lease',
      label: '租赁管理',
      shortLabel: '租赁',
      icon: Home,
      defaultHref: '/renting/shared-house',
      show: canShowLeaseModule(hasPermission),
      matchPath: (p) =>
        p.startsWith('/renting') ||
        p.startsWith('/property') ||
        p.startsWith('/crm') ||
        p.startsWith('/work-orders') ||
        p.startsWith('/iot') ||
        p.startsWith('/patrol') ||
        p.startsWith('/property-verify') ||
        p.startsWith('/hotel-orders') ||
        p.startsWith('/decorate-report') ||
        p.startsWith('/suppliers') ||
        p.startsWith('/assets'),
      subItems: [
        {
          label: '整租管理',
          href: '/renting/exclusive-house',
          match: (p) => p.startsWith('/renting/exclusive-house'),
        },
        {
          label: '合租管理',
          href: '/renting/shared-house',
          match: (p) => p.startsWith('/renting/shared-house'),
        },
        {
          label: '集中管理',
          href: '/renting/centralized-house',
          match: (p) => p.startsWith('/renting/centralized-house'),
        },
        {
          label: '储备房源',
          href: '/crm?tab=housings',
          match: (p, sp) => p.startsWith('/crm') && (!sp.get('tab') || sp.get('tab') === 'housings'),
        },
        {
          label: '储备客源',
          href: '/crm?tab=customers',
          match: (p, sp) => p.startsWith('/crm') && sp.get('tab') === 'customers',
        },
        ...patrolMenuSubItems(hasPermission),
        {
          label: '维修保洁',
          href: '/work-orders',
          match: (p) => p.startsWith('/work-orders'),
        },
        {
          label: '智能硬件',
          href: '/iot',
          match: (p) => p.startsWith('/iot'),
        },
      ],
    },
    {
      key: 'finance',
      label: '财务管理',
      shortLabel: '财务',
      icon: Wallet,
      defaultHref: '/finance?tab=bills',
      show: hasPermission(AUTH_CODES.FINANCE_BILL_VIEW),
      matchPath: (p) => p.startsWith('/finance'),
      subItems: [
        {
          label: '流水账',
          href: '/finance?tab=bills',
          match: (p, sp) =>
            p.startsWith('/finance') &&
            (!sp.get('tab') || sp.get('tab') === 'bills' || sp.get('tab') === 'flows' || sp.get('tab') === 'reversals'),
        },
        {
          label: '欠款统计',
          href: '/finance?tab=arrears',
          match: (p, sp) => p.startsWith('/finance') && sp.get('tab') === 'arrears',
        },
        {
          label: '收支计划',
          href: '/finance?tab=plan',
          match: (p, sp) => p.startsWith('/finance') && sp.get('tab') === 'plan',
        },
        {
          label: '代付管理',
          href: '/finance?tab=payouts',
          match: (p, sp) => p.startsWith('/finance') && sp.get('tab') === 'payouts',
        },
        {
          label: '开票管理',
          separated: true,
          href: '/finance?tab=wallets',
          match: (p, sp) => p.startsWith('/finance') && sp.get('tab') === 'wallets',
        },
      ],
    },
    {
      key: 'approval',
      label: '审批中心',
      shortLabel: '审批',
      icon: ClipboardCheck,
      defaultHref: '/approvals?tab=business',
      show: hasPermission(AUTH_CODES.APPROVAL_BUSINESS_VIEW),
      matchPath: (p) => p.startsWith('/approvals'),
      subItems: [
        {
          label: '业务审批',
          href: '/approvals?tab=business',
          match: (p, sp) => p.startsWith('/approvals') && (!sp.get('tab') || sp.get('tab') === 'business'),
        },
        {
          label: '储备审批',
          href: '/approvals?tab=reserve',
          match: (p, sp) => p.startsWith('/approvals') && sp.get('tab') === 'reserve',
        },
        {
          label: '申请管理',
          href: '/approvals?tab=applications',
          match: (p, sp) => p.startsWith('/approvals') && sp.get('tab') === 'applications',
        },
      ],
    },
    {
      key: 'contract',
      label: '合同管理',
      shortLabel: '合同',
      icon: FileText,
      defaultHref: '/contracts?tab=tenant',
      show: hasPermission(AUTH_CODES.CONTRACT_TREATY_VIEW),
      matchPath: (p) => p.startsWith('/contracts'),
      subItems: [
        {
          label: '租客合同',
          href: '/contracts?tab=tenant',
          match: (p, sp) => p.startsWith('/contracts') && (!sp.get('tab') || sp.get('tab') === 'tenant'),
        },
        {
          label: '房东合同',
          href: '/contracts?tab=landlord',
          match: (p, sp) => p.startsWith('/contracts') && sp.get('tab') === 'landlord',
        },
        {
          label: '企业合同',
          href: '/contracts?tab=enterprise',
          match: (p, sp) => p.startsWith('/contracts') && sp.get('tab') === 'enterprise',
        },
        {
          label: '电子合同模板',
          href: '/contracts?tab=templates',
          match: (p, sp) => p.startsWith('/contracts') && sp.get('tab') === 'templates',
        },
      ],
    },
    {
      key: 'hr',
      label: '人事行政',
      shortLabel: '行政',
      icon: Users,
      defaultHref: '/hr?tab=staff',
      show: hasPermission(AUTH_CODES.SYSTEM_ORG_MANAGE) || hasPermission(AUTH_CODES.MODULE_HR),
      matchPath: (p) => p.startsWith('/hr'),
      subItems: [
        {
          label: '人事管理',
          href: '/hr?tab=staff',
          match: (p, sp) => p.startsWith('/hr') && (!sp.get('tab') || sp.get('tab') === 'staff'),
        },
        {
          label: '薪资管理',
          href: '/hr?tab=payroll',
          match: (p, sp) => p.startsWith('/hr') && sp.get('tab') === 'payroll',
        },
        {
          label: '考勤管理',
          href: '/hr?tab=attendance',
          match: (p, sp) => p.startsWith('/hr') && sp.get('tab') === 'attendance',
        },
        {
          label: '工作职责',
          href: '/hr?tab=duties',
          match: (p, sp) => p.startsWith('/hr') && sp.get('tab') === 'duties',
        },
        {
          label: '出门管理',
          href: '/hr?tab=outings',
          match: (p, sp) => p.startsWith('/hr') && sp.get('tab') === 'outings',
        },
        {
          label: '库房管理',
          href: '/hr?tab=warehouse',
          match: (p, sp) => p.startsWith('/hr') && sp.get('tab') === 'warehouse',
        },
      ],
    },
    {
      key: 'wechat',
      label: '微信管理',
      shortLabel: '微信',
      icon: MessageSquare,
      defaultHref: '/wechat?tab=repair',
      show: hasPermission(AUTH_CODES.LEASE_HOUSING_VIEW),
      matchPath: (p) => p.startsWith('/wechat'),
      subItems: [
        {
          label: '微信报修',
          href: '/wechat?tab=repair',
          match: (p, sp) => p.startsWith('/wechat') && (!sp.get('tab') || sp.get('tab') === 'repair'),
        },
        {
          label: '投诉建议',
          href: '/wechat?tab=complain',
          match: (p, sp) => p.startsWith('/wechat') && sp.get('tab') === 'complain',
        },
        {
          label: '预约看房',
          href: '/wechat?tab=viewing',
          match: (p, sp) => p.startsWith('/wechat') && sp.get('tab') === 'viewing',
        },
        {
          label: '退房转租',
          href: '/wechat?tab=checkout',
          match: (p, sp) => p.startsWith('/wechat') && sp.get('tab') === 'checkout',
        },
        {
          label: '微信公告',
          href: '/wechat?tab=announcements',
          match: (p, sp) => p.startsWith('/wechat') && sp.get('tab') === 'announcements',
        },
        {
          label: '微信收款',
          href: '/wechat?tab=payments',
          match: (p, sp) => p.startsWith('/wechat') && sp.get('tab') === 'payments',
        },
        {
          label: '房东反馈',
          href: '/wechat?tab=landlord_feedback',
          match: (p, sp) => p.startsWith('/wechat') && sp.get('tab') === 'landlord_feedback',
        },
        {
          label: '房东加盟',
          href: '/wechat?tab=landlord_join',
          match: (p, sp) => p.startsWith('/wechat') && sp.get('tab') === 'landlord_join',
        },
        {
          label: '评价管理',
          href: '/wechat?tab=reviews',
          match: (p, sp) => p.startsWith('/wechat') && sp.get('tab') === 'reviews',
        },
      ],
    },
    {
      key: 'bpm',
      label: 'BPM · 敬请期待',
      shortLabel: 'BPM',
      icon: Workflow,
      show: true,
      matchPath: () => false,
      subItems: [],
    },
    {
      key: 'marketing',
      label: '营销推广',
      shortLabel: '推广',
      icon: Megaphone,
      defaultHref: '/marketing?tab=coupons',
      show: hasPermission(AUTH_CODES.MODULE_MARKETING) || hasPermission(AUTH_CODES.LEASE_HOUSING_VIEW),
      matchPath: (p) => p.startsWith('/marketing'),
      subItems: [
        {
          label: '代金券',
          href: '/marketing?tab=coupons',
          match: (p, sp) => p.startsWith('/marketing') && (!sp.get('tab') || sp.get('tab') === 'coupons'),
        },
        {
          label: '房源推广',
          href: '/marketing?tab=promotion',
          match: (p, sp) => p.startsWith('/marketing') && sp.get('tab') === 'promotion',
        },
        {
          label: '出房通',
          href: '/marketing?tab=chufangtong',
          match: (p, sp) => p.startsWith('/marketing') && sp.get('tab') === 'chufangtong',
        },
        {
          label: '58租客',
          href: '/marketing?tab=tenant58',
          match: (p, sp) => p.startsWith('/marketing') && sp.get('tab') === 'tenant58',
        },
        {
          label: '微信发房',
          href: '/marketing?tab=wechat_house',
          match: (p, sp) => p.startsWith('/marketing') && sp.get('tab') === 'wechat_house',
        },
        {
          label: '资金监管',
          href: '/marketing?tab=supervision',
          match: (p, sp) => p.startsWith('/marketing') && sp.get('tab') === 'supervision',
        },
      ],
    },
    {
      key: 'business',
      label: '商务中心',
      shortLabel: '商务',
      icon: Store,
      defaultHref: '/business?tab=online_store',
      show: hasPermission(AUTH_CODES.SYSTEM_RULES_MANAGE) || hasPermission(AUTH_CODES.FINANCE_BILL_VIEW),
      matchPath: (p) => p.startsWith('/business'),
      subItems: [
        {
          label: '在线商城',
          href: '/business?tab=online_store',
          match: (p, sp) => p.startsWith('/business') && (!sp.get('tab') || sp.get('tab') === 'online_store'),
        },
      ],
    },
    {
      key: 'reports',
      label: '统计报表',
      shortLabel: '统计',
      icon: BarChart3,
      defaultHref: '/reports?tab=operation',
      show: hasPermission(AUTH_CODES.FINANCE_BILL_VIEW) || hasPermission(AUTH_CODES.MODULE_STATISTICS),
      matchPath: (p) => p.startsWith('/reports'),
      subItems: [
        {
          label: '业绩报表',
          href: '/reports?tab=performance',
          match: (p, sp) => p.startsWith('/reports') && sp.get('tab') === 'performance',
        },
        {
          label: '财务报表',
          href: '/reports?tab=finance',
          match: (p, sp) => p.startsWith('/reports') && sp.get('tab') === 'finance',
        },
        {
          label: '退房报表',
          href: '/reports?tab=checkout',
          match: (p, sp) => p.startsWith('/reports') && sp.get('tab') === 'checkout',
        },
        {
          label: '运营统计',
          href: '/reports?tab=operation',
          match: (p, sp) => p.startsWith('/reports') && (!sp.get('tab') || sp.get('tab') === 'operation'),
        },
      ],
    },
    {
      key: 'settings',
      label: '系统设置',
      shortLabel: '设置',
      icon: Settings,
      defaultHref: '/settings?tab=stores',
      show:
        hasPermission(AUTH_CODES.MODULE_SYSTEM) ||
        hasPermission(AUTH_CODES.SYSTEM_ORG_MANAGE) ||
        hasPermission(AUTH_CODES.SYSTEM_RBAC_MANAGE),
      matchPath: (p) => p.startsWith('/settings'),
      subItems: [
        {
          label: '店面设置',
          href: '/settings?tab=stores',
          match: (p, sp) =>
            p.startsWith('/settings') && (!sp.get('tab') || sp.get('tab') === 'stores' || sp.get('tab') === 'org'),
        },
        {
          label: '员工授权',
          href: '/settings?tab=rbac',
          match: (p, sp) => p.startsWith('/settings') && sp.get('tab') === 'rbac',
        },
        {
          label: '字典设置',
          href: '/settings?tab=dict',
          match: (p, sp) => p.startsWith('/settings') && sp.get('tab') === 'dict',
        },
        {
          label: '合同设置',
          href: '/settings?tab=contract',
          match: (p, sp) => p.startsWith('/settings') && sp.get('tab') === 'contract',
        },
        {
          label: '短信设置',
          href: '/settings?tab=sms',
          match: (p, sp) => p.startsWith('/settings') && sp.get('tab') === 'sms',
        },
        {
          label: '微信设置',
          href: '/settings?tab=wechat',
          match: (p, sp) => p.startsWith('/settings') && sp.get('tab') === 'wechat',
        },
        {
          label: '支付设置',
          href: '/settings?tab=payment',
          match: (p, sp) => p.startsWith('/settings') && sp.get('tab') === 'payment',
        },
        {
          label: '回收站',
          href: '/settings?tab=recycle',
          match: (p, sp) => p.startsWith('/settings') && sp.get('tab') === 'recycle',
        },
        {
          label: '黑名单',
          href: '/settings?tab=blacklist',
          match: (p, sp) => p.startsWith('/settings') && sp.get('tab') === 'blacklist',
        },
      ],
    },
  ];

  const modules = rawModules.filter((m) => m.show);
  if (loading || !profile) {
    return (
      <div className="mw-workspace-bg flex min-h-screen flex-col items-center justify-center gap-3 text-sm text-[#4f5368]">
        <MengineLogo className="h-9 w-9 animate-pulse" />
        <span className="tracking-tight text-[#526077]">正在进入工作空间...</span>
      </div>
    );
  }

  const handleAcknowledge = async (id: string) => {
    await apiRequest(`/api/v1/audit-alerts/${id}/acknowledge`, { method: 'POST' });
    await queryClient.invalidateQueries({ queryKey: ['audit-alerts'] });
  };

  const unackedCount = alerts?.length ?? 0;
  const activeCompany = profile.availableCompanies.find((c) => c.companyId === profile.companyId);
  const contextTab = contextMenu ? tabs.find((t) => t.key === contextMenu.key) : null;

  return (
    <div className="mw-workspace-bg flex min-h-screen text-[#191b2e] [--mw-workspace-footer-height:32px]">
      <WorkspaceNavigation modules={modules} pathname={pathname} searchParams={searchParams} />

      {/* Right Column: Top QFT Header Strip + Full-Viewport Workspace Canvas */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="mw-glass-header sticky top-0 z-30 flex h-[46px] shrink-0 items-center justify-between gap-2 px-2.5">
          {/* Left Multi-Tab Strip (HeaderTabs) */}
          <div className="relative flex min-w-0 flex-1 items-center gap-1">
            <div
              ref={tabStripRef}
              className="mw-no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1 pr-6"
            >
              {tabs.map((t) => {
                const isActive = t.key === activeKey;
                return (
                  <div
                    key={t.key}
                    data-tab-key={t.key}
                    onClick={() => router.push(t.href)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      const x = Math.min(e.clientX, window.innerWidth - 170);
                      const y = Math.min(e.clientY, window.innerHeight - 180);
                      setContextMenu({ key: t.key, x, y });
                    }}
                    title={t.title}
                    className={`group mw-tab-item ${isActive ? 'mw-tab-item-active' : ''}`}
                  >
                    {t.system ? (
                      <Home className={`h-3.5 w-3.5 shrink-0 ${isActive ? 'text-[#245ce5]' : 'text-[#647189]'}`} />
                    ) : t.pinned ? (
                      <Pin className={`h-3 w-3 shrink-0 ${isActive ? 'text-[#245ce5]' : 'text-[#8b8fa3]'}`} />
                    ) : null}
                    <span>{t.title}</span>
                    {!t.system && (
                      <button
                        type="button"
                        aria-label={`关闭 ${t.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          closeTab(t.key);
                        }}
                        className={`rounded p-0.5 transition ${
                          isActive
                            ? 'text-[#647189] hover:bg-[#e4eeff] hover:text-[#185bb1]'
                            : 'text-[#8b8fa3] opacity-70 hover:bg-[#dce4ec]/60 hover:text-[#191b2e] group-hover:opacity-100'
                        }`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="pointer-events-none absolute bottom-0 right-8 top-0 w-6 bg-gradient-to-l from-white/95 to-transparent" />

            {/* Tab Actions Dropdown */}
            <div className="relative shrink-0">
              <button
                type="button"
                aria-label="页签操作菜单"
                onClick={(e) => {
                  e.stopPropagation();
                  setTabActionsOpen((v) => !v);
                  setContextMenu(null);
                  setUserMenuOpen(false);
                }}
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#dce4ec]/70 bg-white/70 text-[#526077] transition hover:bg-white hover:text-[#191b2e]"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>

              {tabActionsOpen && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="mw-popover absolute right-0 top-9 z-50 w-48 p-1.5 text-[12px]"
                >
                  <div className="px-2.5 py-1 text-[11px] font-medium text-[#8b8fa3]">已打开页签 ({tabs.length})</div>
                  <div className="max-h-48 overflow-y-auto">
                    {tabs.map((t) => (
                      <button
                        key={t.key}
                        type="button"
                        onClick={() => {
                          setTabActionsOpen(false);
                          router.push(t.href);
                        }}
                        className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition ${
                          t.key === activeKey
                            ? 'bg-[#e4eeff] font-semibold text-[#185bb1]'
                            : 'text-[#4f5368] hover:bg-[#f3f6fa]'
                        }`}
                      >
                        <span className="truncate">{t.title}</span>
                        {t.pinned && <Pin className="h-3 w-3 shrink-0 text-[#8b8fa3]" />}
                      </button>
                    ))}
                  </div>
                  <div className="my-1 border-t border-[#e8eef5]" />
                  <button
                    type="button"
                    onClick={() => {
                      setTabActionsOpen(false);
                      closeOtherTabs(activeKey);
                    }}
                    className="flex w-full rounded-lg px-2.5 py-1.5 text-left text-[#4f5368] hover:bg-[#f3f6fa]"
                  >
                    关闭其他页签
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTabActionsOpen(false);
                      closeAllTabs();
                    }}
                    className="flex w-full rounded-lg px-2.5 py-1.5 text-left text-[#a43e42] hover:bg-[#fff6f5]"
                  >
                    关闭全部页签
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Right HeaderToolbar (QFT 1:1 Compact Utilities in Mengine Style) */}
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => setQrModalOpen(true)}
              className="hidden h-[30px] items-center gap-1 rounded-[7px] px-2 text-[12px] font-medium text-[#4f5368] transition hover:bg-[#eef4ff] hover:text-[#245ce5] md:inline-flex"
            >
              <QrCode className="h-3.5 w-3.5 text-[#245ce5]" />
              <span>收款码</span>
            </button>

            {hasPermission(AUTH_CODES.FINANCE_BILL_VIEW) && (
              <div className="relative hidden md:block">
                <button
                  type="button"
                  aria-label="我的钱包"
                  aria-haspopup="menu"
                  aria-expanded={walletMenuOpen}
                  onClick={(event) => {
                    event.stopPropagation();
                    setWalletMenuOpen((value) => !value);
                    setHelpMenuOpen(false);
                  }}
                  className="inline-flex h-[30px] items-center gap-1 rounded-[7px] px-2 text-[12px] font-medium text-[#4f5368] transition hover:bg-[#eef4ff] hover:text-[#245ce5]"
                >
                  <Wallet className="h-3.5 w-3.5 text-[#245ce5]" />
                  <span>我的钱包</span>
                  <ChevronDown className="h-3 w-3 text-[#647189]" />
                </button>
                {walletMenuOpen && (
                  <div
                    role="menu"
                    aria-label="我的钱包"
                    onClick={(event) => event.stopPropagation()}
                    className="mw-popover absolute right-0 top-9 z-50 w-64 p-1.5 text-[12px]"
                  >
                    <Link
                      href="/wallet"
                      onClick={() => setWalletMenuOpen(false)}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[#4f5368] hover:bg-[#f3f6fa] hover:text-[#185bb1]"
                    >
                      <Wallet className="h-3.5 w-3.5 text-[#245ce5]" />
                      <span className="truncate">{activeCompany?.companyName || '当前企业'}钱包账户</span>
                    </Link>
                  </div>
                )}
              </div>
            )}

            <Link
              href="/dashboard?openHomeSettings=1"
              className="hidden h-[30px] items-center gap-1 rounded-[7px] px-2 text-[12px] font-medium text-[#4f5368] transition hover:bg-[#eef4ff] hover:text-[#245ce5] lg:inline-flex"
            >
              <Settings className="h-3.5 w-3.5 text-[#245ce5]" />
              <span>首页设置</span>
            </Link>

            <div className="relative">
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  setHelpMenuOpen((value) => !value);
                  setWalletMenuOpen(false);
                }}
                aria-label="帮助中心"
                aria-haspopup="menu"
                aria-expanded={helpMenuOpen}
                title="帮助中心"
                className="inline-flex h-[30px] items-center gap-1 rounded-[7px] px-2 text-[12px] font-medium text-[#4f5368] transition hover:bg-[#eef4ff] hover:text-[#245ce5]"
              >
                <HelpCircle className="h-3.5 w-3.5 text-[#245ce5]" />
                <span className="hidden xl:inline">帮助中心</span>
                <ChevronDown className="h-3 w-3 text-[#647189]" />
              </button>
              {helpMenuOpen && (
                <div
                  role="menu"
                  aria-label="帮助中心菜单"
                  onClick={(event) => event.stopPropagation()}
                  className="mw-popover absolute right-0 top-9 z-50 w-44 p-1.5 text-[12px]"
                >
                  {QFT_HELP_MENU_ITEMS.map((item) => {
                    if (item !== '400投诉电话') {
                      return (
                        <a
                          key={item}
                          href={item === '帮助中心' ? QFT_HELP_DIRECTORY_URL : QFT_HELP_CHANGELOG_URL}
                          target="_blank"
                          rel="noreferrer"
                          onClick={() => setHelpMenuOpen(false)}
                          className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-[#4f5368] hover:bg-[#f3f6fa]"
                        >
                          {item}
                        </a>
                      );
                    }
                    return (
                      <button
                        key={item}
                        type="button"
                        onClick={() => {
                          setHelpMenuOpen(false);
                          setComplaintDialogOpen(true);
                        }}
                        className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-[#4f5368] hover:bg-[#f3f6fa]"
                      >
                        {item}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {canAckAlerts && (
              <button
                type="button"
                onClick={() => setAlertDrawerOpen(true)}
                className="relative inline-flex h-[30px] items-center gap-1 rounded-[7px] px-2 text-[12px] font-medium text-[#4f5368] transition hover:bg-[#eef4ff] hover:text-[#245ce5]"
              >
                <Bell className="h-3.5 w-3.5 text-[#9a5b10]" />
                <span className="hidden sm:inline">消息</span>
                {unackedCount > 0 && (
                  <span className="rounded-full bg-[#e11d48] px-1.5 py-0 text-[10px] font-semibold text-white tabular-nums">
                    {unackedCount > 99 ? '99+' : unackedCount}
                  </span>
                )}
              </button>
            )}

            <a
              href={`https://chat.quanfangtongvip.com/chat/?visitorId=${encodeURIComponent(profile.userId)}&product=qft`}
              target="_blank"
              rel="noreferrer"
              aria-label="客服"
              title="在线客服"
              onClick={() => setHelpMenuOpen(false)}
              className="inline-flex h-[30px] items-center gap-1 rounded-[7px] px-2 text-[12px] font-medium text-[#4f5368] transition hover:bg-[#eef4ff] hover:text-[#245ce5]"
            >
              <Headphones className="h-3.5 w-3.5 text-[#245ce5]" />
              <span className="hidden xl:inline">客服</span>
            </a>

            <div className="mx-0.5 hidden h-4 w-px bg-[#dce4ec] lg:block" />

            {/* User Profile Menu */}
            <div className="relative">
              <button
                type="button"
                aria-label={profile.displayName}
                aria-expanded={userMenuOpen}
                onClick={(e) => {
                  e.stopPropagation();
                  setUserMenuOpen((v) => !v);
                  setTabActionsOpen(false);
                  setContextMenu(null);
                }}
                className="flex h-[30px] items-center gap-1.5 rounded-[8px] border border-[#dce4ec]/80 bg-white/85 px-2 text-[12px] transition hover:bg-white"
              >
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#e4eeff] text-[11px] font-semibold text-[#185bb1]">
                  {profile.displayName.slice(0, 1)}
                </span>
                <span className="hidden max-w-[76px] truncate font-medium text-[#191b2e] lg:inline">
                  {profile.displayName}
                </span>
                <ChevronDown className="h-3 w-3 text-[#647189]" />
              </button>

              {userMenuOpen && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="mw-popover absolute right-0 top-9 z-50 w-56 p-2 text-[12px]"
                >
                  <div className="rounded-lg bg-[#f3f6fa]/80 px-3 py-2">
                    <div className="font-semibold text-[#191b2e]">{profile.displayName}</div>
                    <div className="mt-0.5 text-[11px] text-[#647189] tabular-nums">{profile.phoneMasked}</div>
                    <div className="mt-1 text-[11px] text-[#526077]">
                      权限：{profile.isSuperManager ? '全企业管理' : DATA_RANGE_LABELS[profile.dataRange] || profile.dataRange}
                    </div>
                  </div>
                  <div className="my-1.5 border-t border-[#e8eef5]" />
                  {logoutError && (
                    <div role="alert" className="mb-1.5 rounded-lg border border-[#f3c9cb] bg-[#fff6f5] px-2.5 py-1.5 text-[11px] text-[#a43e42]">
                      {logoutError}
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={loggingOut}
                    onClick={() => void handleLogout()}
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[#a43e42] transition hover:bg-[#fff6f5] disabled:opacity-50"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    {loggingOut ? '正在退出...' : '退出登录'}
                  </button>
                </div>
              )}
            </div>

            <StoreCitySwitcher key={profile.companyId} />

            {/* Compact Company Switcher */}
            <MwSelect
              aria-label="切换企业"
              disabled={switchingCompany}
              size="xs"
              leadingIcon={<Building2 className="h-3.5 w-3.5 text-[#245ce5]" />}
              value={profile.companyId}
              onChange={(e) => void switchCompany(e.target.value)}
              className="w-[160px]"
            >
              {profile.availableCompanies.map((c) => (
                <option key={c.companyId} value={c.companyId}>
                  {c.companyName}
                </option>
              ))}
            </MwSelect>
          </div>
        </header>

        {/* Main Content Canvas (Edge-to-edge tight padding matching QFT viewport fit) */}
        <main key={pathname} className="mw-page-enter flex min-w-0 flex-1 flex-col p-2">
          <div className="flex min-h-0 flex-1 flex-col">{children}</div>
        </main>
        <WorkspaceFooter />
      </div>

      {/* Tab Context Menu */}
      {contextMenu && contextTab && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{ left: contextMenu.x, top: contextMenu.y }}
          className="mw-popover fixed z-50 w-40 p-1.5 text-[12px]"
        >
          {!contextTab.system && (
            <>
              <button
                type="button"
                onClick={() => {
                  togglePinTab(contextTab.key);
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#4f5368] hover:bg-[#f3f6fa]"
              >
                <Pin className="h-3.5 w-3.5 text-[#245ce5]" />
                {contextTab.pinned ? '取消固定' : '固定页签'}
              </button>
              <button
                type="button"
                onClick={() => {
                  closeTab(contextTab.key);
                  setContextMenu(null);
                }}
                className="flex w-full rounded-lg px-2.5 py-1.5 text-left text-[#4f5368] hover:bg-[#f3f6fa]"
              >
                关闭当前
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              closeOtherTabs(contextTab.key);
              setContextMenu(null);
            }}
            className="flex w-full rounded-lg px-2.5 py-1.5 text-left text-[#4f5368] hover:bg-[#f3f6fa]"
          >
            关闭其他页签
          </button>
          <button
            type="button"
            onClick={() => {
              closeRightTabs(contextTab.key);
              setContextMenu(null);
            }}
            className="flex w-full rounded-lg px-2.5 py-1.5 text-left text-[#4f5368] hover:bg-[#f3f6fa]"
          >
            关闭右侧页签
          </button>
          <div className="my-1 border-t border-[#e8eef5]" />
          <button
            type="button"
            onClick={() => {
              closeAllTabs();
              setContextMenu(null);
            }}
            className="flex w-full rounded-lg px-2.5 py-1.5 text-left text-[#a43e42] hover:bg-[#fff6f5]"
          >
            关闭全部页签
          </button>
        </div>
      )}

      <QftDetailModal
        open={complaintDialogOpen}
        title="400投诉电话"
        maxWidthClass="max-w-sm"
        onClose={() => setComplaintDialogOpen(false)}
      >
        <p className="text-[13px] leading-relaxed text-[#526077]">您可以拨打投诉热线反馈您的问题以获得帮助，我们期待您的宝贵意见！</p>
        <p className="mt-3 text-[14px] font-semibold text-[#191b2e]">400 640 1818 (周一~周日 9：00-20：00)</p>
      </QftDetailModal>

      {/* Online Collection QR Modal（batch-A「公寓专属在线收款码」） */}
      {qrModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <div
            role="dialog"
            aria-label="公寓专属在线收款码"
            className="w-full max-w-sm rounded-[20px] border border-[#dce4ec] bg-white p-6 text-center shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[#f0f4f9] pb-3">
              <div className="text-left">
                <h3 className="text-[15px] font-semibold text-[#191b2e]">公寓专属在线收款码</h3>
                <p className="text-[11px] text-[#647189]">{activeCompany?.companyName || '当前企业'}</p>
              </div>
              <button
                type="button"
                aria-label="关闭收款码"
                onClick={() => {
                  setQrSaveNotice(null);
                  setQrModalOpen(false);
                }}
                className="rounded-lg p-1 text-[#8b8fa3] hover:bg-[#f3f6fa]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="my-5 flex flex-col items-center">
              <div className="mw-well flex h-44 w-44 items-center justify-center rounded-[16px] p-4">
                <svg viewBox="0 0 120 120" className="h-36 w-36 text-[#191b2e]" aria-label="收款码示意">
                  <rect x="8" y="8" width="32" height="32" rx="4" fill="none" stroke="currentColor" strokeWidth="6" />
                  <rect x="17" y="17" width="14" height="14" rx="2" fill="currentColor" />
                  <rect x="80" y="8" width="32" height="32" rx="4" fill="none" stroke="currentColor" strokeWidth="6" />
                  <rect x="89" y="17" width="14" height="14" rx="2" fill="currentColor" />
                  <rect x="8" y="80" width="32" height="32" rx="4" fill="none" stroke="currentColor" strokeWidth="6" />
                  <rect x="17" y="89" width="14" height="14" rx="2" fill="currentColor" />
                  <path
                    d="M52 12h8v14h-8zM64 18h8v8h-8zM50 40h18v8H50zM12 52h16v8H12zM36 52h10v16H36zM56 54h12v12H56zM78 50h14v8H78zM98 52h14v14H98zM52 74h10v18H52zM72 72h16v10H72zM94 74h16v12H94zM72 92h10v20H72zM88 94h22v16H88z"
                    fill="#245ce5"
                  />
                </svg>
              </div>
              <p className="mt-3 text-[12px] leading-relaxed text-[#526077]">
                温馨提示：该二维码可提供给租客便捷登录，如您想更换二维码，请联系客服~
              </p>
              {qrSaveNotice && (
                <p role="status" className="mt-2 rounded-[8px] bg-[#fef7ec] px-3 py-1.5 text-[11.5px] text-[#9a5b10]">
                  {qrSaveNotice}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => setQrSaveNotice('待采集：保存至电脑接口尚未采集，本次不发请求')}
              className="mw-btn-primary w-full py-2 text-[12px] font-medium"
            >
              保存至电脑
            </button>
          </div>
        </div>
      )}

      {/* Audit Alert Slide-Over Drawer */}
      {alertDrawerOpen && (
        <div className="fixed inset-0 z-50 flex justify-end bg-[#191b2e]/25 backdrop-blur-xs">
          <div className="flex h-full w-full max-w-md flex-col border-l border-[#dce4ec] bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#dce4ec] px-5 py-4">
              <div>
                <h3 className="text-[15px] font-semibold text-[#191b2e]">高敏感账务审计待办</h3>
                <p className="text-[12px] text-[#647189]">修改应收额或反平账红冲需逐条确认已读</p>
              </div>
              <button
                type="button"
                onClick={() => setAlertDrawerOpen(false)}
                className="rounded-lg p-1.5 text-[#8b8fa3] hover:bg-[#f3f6fa] hover:text-[#191b2e]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 space-y-3 overflow-y-auto p-5">
              {(!alerts || alerts.length === 0) && (
                <div className="rounded-[14px] border border-dashed border-[#dce4ec] p-6 text-center text-[13px] text-[#8b8fa3]">
                  暂无未确认的高敏审计提醒
                </div>
              )}
              {alerts?.map((al) => (
                <div key={al.id} className="rounded-[14px] border border-[#f3d9a8] bg-[#fef7ec]/60 p-4">
                  <div className="flex items-center justify-between">
                    <span className="rounded-full border border-[#f3c9cb] bg-[#fff6f5] px-2.5 py-0.5 text-[11px] font-medium text-[#a43e42]">
                      {AUDIT_ALERT_TYPE_LABELS[al.alertType] || al.alertType}
                    </span>
                    <span className="text-[11px] text-[#8b8fa3] tabular-nums">
                      {al.createdAt.slice(0, 16).replace('T', ' ')}
                    </span>
                  </div>
                  <p className="mt-2.5 text-[13px] leading-relaxed text-[#191b2e]">{al.summaryText}</p>
                  {al.amountInvolved && (
                    <div className="mt-1.5 text-[12px] font-semibold text-[#4f5368] tabular-nums">
                      涉及金额：¥{al.amountInvolved}
                    </div>
                  )}
                  <div className="mt-3 flex justify-end">
                    <button
                      type="button"
                      onClick={() => void handleAcknowledge(al.id)}
                      className="mw-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      确认已读
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <Suspense
      fallback={
        <div className="mw-workspace-bg flex min-h-screen items-center justify-center text-sm text-[#4f5368]">
          正在初始化工作空间...
        </div>
      }
    >
      <AppShellInner>{children}</AppShellInner>
    </Suspense>
  );
}

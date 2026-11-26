'use client';

import React, { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  History,
  ScanFace,
  Shield,
  ShieldCheck,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { apiRequest } from '@/lib/api';
import { useAuth } from '@/components/auth-provider';
import type {
  RbacOrgRefs,
  RbacPositionDetail,
  RbacPositionSummary,
} from './rbac-types';
import { RbacEmployeesTab } from './rbac-employees-tab';
import { RbacPositionsTab } from './rbac-positions-tab';
import { RbacUnassignedTab } from './rbac-unassigned-tab';
import {
  AuditLogsModal,
  CoreFieldSettingsModal,
  FaceVerifyModal,
} from './rbac-global-modals';
import { RbacPositionDrawer } from './rbac-position-drawer';

export function RbacCenter() {
  const { profile } = useAuth();
  const queryClient = useQueryClient();

  // Navigation tab: employees | positions | unassigned
  const [activeTab, setActiveTab] = useState<'employees' | 'positions' | 'unassigned'>('employees');

  // Inter-tab filtering: jump from positions list to employee list with preset
  const [filterPreset, setFilterPreset] = useState<{
    positionId?: string;
    status?: 'ACTIVE' | 'DISABLED';
  } | null>(null);

  // Global modals state
  const [coreFieldsOpen, setCoreFieldsOpen] = useState(false);
  const [faceVerifyOpen, setFaceVerifyOpen] = useState(false);
  const [auditLogsOpen, setAuditLogsOpen] = useState(false);

  // Position drawer (create / edit)
  const [posDrawer, setPosDrawer] = useState<{
    open: boolean;
    mode: 'create' | 'edit';
    positionId: string | null;
  }>({
    open: false,
    mode: 'create',
    positionId: null,
  });

  // Notification toast
  const [notification, setNotification] = useState<string | null>(null);

  const showNotification = (msg: string) => {
    setNotification(msg);
    setTimeout(() => {
      setNotification((curr) => (curr === msg ? null : curr));
    }, 4000);
  };

  // 1. Load Positions
  const { data: positionsData } = useQuery({
    queryKey: ['rbac-positions', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<RbacPositionSummary[]>('/api/v1/rbac/positions')).data,
  });
  const positions: RbacPositionSummary[] = positionsData ?? [];

  // 2. Load Org References (cities, stores, groups)
  const { data: citiesData } = useQuery({
    queryKey: ['org-cities', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<Array<{ id: string; cityCode: string; cityName: string }>>('/api/v1/org/cities')).data,
  });

  const { data: storesData } = useQuery({
    queryKey: ['org-stores-full', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<Array<{ id: string; cityId: string; storeName: string; cityName: string }>>('/api/v1/org/stores?pageSize=100')).data,
  });

  const { data: groupsData } = useQuery({
    queryKey: ['org-groups', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<Array<{ id: string; storeId: string; groupName: string }>>('/api/v1/org/groups')).data,
  });

  const orgRefs: RbacOrgRefs = useMemo(
    () => ({
      cities: citiesData ?? [],
      stores: storesData ?? [],
      groups: groupsData ?? [],
    }),
    [citiesData, storesData, groupsData],
  );

  // 3. Unassigned count badge query
  const [unassignedCount, setUnassignedCount] = useState(0);

  const handleJumpToEmployees = (posId: string, status: 'ACTIVE' | 'DISABLED') => {
    setFilterPreset({ positionId: posId, status });
    setActiveTab('employees');
  };

  const handleOpenCreatePos = () => {
    setPosDrawer({
      open: true,
      mode: 'create',
      positionId: null,
    });
  };

  const handleOpenEditPos = (positionId: string) => {
    setPosDrawer({
      open: true,
      mode: 'edit',
      positionId,
    });
  };

  const handlePosSaved = async (_savedRole: RbacPositionDetail, message: string) => {
    setPosDrawer({ open: false, mode: 'create', positionId: null });
    showNotification(message);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['rbac-positions'] }),
      queryClient.invalidateQueries({ queryKey: ['rbac-employees'] }),
    ]);
  };

  return (
    <div className="space-y-4">
      {/* Toast Notification */}
      {notification && (
        <div className="fixed top-5 right-5 z-[9999] flex items-center gap-2.5 rounded-[10px] border border-[#bbf7d0] bg-[#f0fdf4] px-4 py-3 text-[13px] font-medium text-[#166534] shadow-lg animate-in slide-in-from-top-2 duration-200">
          <CheckCircle2 className="h-4 w-4 text-[#16a34a] flex-shrink-0" />
          <span>{notification}</span>
          <button
            type="button"
            onClick={() => setNotification(null)}
            className="ml-2 text-[#16a34a] hover:text-[#14532d]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Main Header & Sub-Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e2e8f0] pb-3">
        {/* Navigation Tabs */}
        <div className="flex items-center gap-1 rounded-[10px] bg-[#f1f5f9] p-1">
          <button
            type="button"
            onClick={() => {
              setActiveTab('employees');
            }}
            className={`flex items-center gap-2 rounded-[8px] px-4 py-2 text-[13px] font-medium transition-all ${
              activeTab === 'employees'
                ? 'bg-white text-[#245ce5] shadow-sm font-semibold'
                : 'text-[#64748b] hover:text-[#191b2e]'
            }`}
          >
            <Users className="h-4 w-4" />
            <span>员工/部门</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab('positions');
            }}
            className={`flex items-center gap-2 rounded-[8px] px-4 py-2 text-[13px] font-medium transition-all ${
              activeTab === 'positions'
                ? 'bg-white text-[#245ce5] shadow-sm font-semibold'
                : 'text-[#64748b] hover:text-[#191b2e]'
            }`}
          >
            <Shield className="h-4 w-4" />
            <span>职位/权限</span>
            <span className="rounded-full bg-[#e2e8f0] px-1.5 py-0.2 text-[11px] text-[#475569]">
              {positions.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab('unassigned');
            }}
            className={`flex items-center gap-2 rounded-[8px] px-4 py-2 text-[13px] font-medium transition-all ${
              activeTab === 'unassigned'
                ? 'bg-white text-[#245ce5] shadow-sm font-semibold'
                : 'text-[#64748b] hover:text-[#191b2e]'
            }`}
          >
            <UserCheck className="h-4 w-4" />
            <span>待分配员工</span>
            {unassignedCount > 0 && (
              <span className="rounded-full bg-[#e05638] px-1.5 py-0.2 text-[11px] font-bold text-white animate-pulse">
                {unassignedCount}
              </span>
            )}
          </button>
        </div>

        {/* Global Action Tools (Aligned 1:1 with QFT System Settings) */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setCoreFieldsOpen(true)}
            className="inline-flex h-[36px] items-center gap-1.5 rounded-[8px] border border-[#dce4ec] bg-white px-3.5 text-[12px] font-medium text-[#334155] shadow-sm hover:border-[#245ce5] hover:text-[#245ce5] transition-colors"
          >
            <ShieldCheck className="h-4 w-4 text-[#245ce5]" />
            <span>核心字段设置</span>
          </button>

          <button
            type="button"
            onClick={() => setFaceVerifyOpen(true)}
            className="inline-flex h-[36px] items-center gap-1.5 rounded-[8px] border border-[#dce4ec] bg-white px-3.5 text-[12px] font-medium text-[#334155] shadow-sm hover:border-[#245ce5] hover:text-[#245ce5] transition-colors"
          >
            <ScanFace className="h-4 w-4 text-[#0ea5e9]" />
            <span>人脸识别设置</span>
          </button>

          <button
            type="button"
            onClick={() => setAuditLogsOpen(true)}
            className="inline-flex h-[36px] items-center gap-1.5 rounded-[8px] border border-[#dce4ec] bg-white px-3.5 text-[12px] font-medium text-[#334155] shadow-sm hover:border-[#245ce5] hover:text-[#245ce5] transition-colors"
          >
            <History className="h-4 w-4 text-[#8b5cf6]" />
            <span>操作日志</span>
          </button>
        </div>
      </div>

      {/* Tab Panels */}
      {activeTab === 'employees' && (
        <RbacEmployeesTab
          orgRefs={orgRefs}
          positions={positions}
          filterPreset={filterPreset}
          onClearPreset={() => setFilterPreset(null)}
          onOpenCreatePosition={handleOpenCreatePos}
          onNotify={showNotification}
          onUnassignedCountChange={(cnt) => setUnassignedCount(cnt)}
        />
      )}

      {activeTab === 'positions' && (
        <RbacPositionsTab
          onOpenCreate={handleOpenCreatePos}
          onOpenEdit={handleOpenEditPos}
          onJumpToEmployees={handleJumpToEmployees}
          onNotify={showNotification}
        />
      )}

      {activeTab === 'unassigned' && (
        <RbacUnassignedTab
          orgRefs={orgRefs}
          positions={positions}
          onOpenCreatePosition={handleOpenCreatePos}
          onNotify={showNotification}
          onRefreshCount={() => {
            queryClient.invalidateQueries({ queryKey: ['rbac-employees'] });
          }}
        />
      )}

      {/* Global Modals & Drawers */}
      <CoreFieldSettingsModal
        open={coreFieldsOpen}
        onClose={() => setCoreFieldsOpen(false)}
        onSaved={showNotification}
      />

      <FaceVerifyModal
        open={faceVerifyOpen}
        onClose={() => setFaceVerifyOpen(false)}
        onSaved={showNotification}
      />

      <AuditLogsModal
        open={auditLogsOpen}
        onClose={() => setAuditLogsOpen(false)}
      />

      {posDrawer.open && (
        <RbacPositionDrawer
          open={posDrawer.open}
          mode={posDrawer.mode}
          positionId={posDrawer.positionId}
          orgRefs={orgRefs}
          allPositions={positions}
          onClose={() => setPosDrawer({ open: false, mode: 'create', positionId: null })}
          onSaved={handlePosSaved}
        />
      )}
    </div>
  );
}

'use client';

import React from 'react';
import { AUTH_CODES } from '@mengine/contracts';
import { AppShell } from '@/components/app-shell';
import { useAuth } from '@/components/auth-provider';
import { ContractSettingsPanel } from '@/components/settings/contract-settings-panel';

export default function ContractSettingsPage() {
  const { hasPermission, loading } = useAuth();
  const canOpen = hasPermission(AUTH_CODES.CONTRACT_TREATY_VIEW) || hasPermission(AUTH_CODES.SYSTEM_RULES_MANAGE);

  return (
    <AppShell>
      <div className="space-y-3">
        <h1 className="text-[18px] font-semibold text-[#191b2e]">合同设置</h1>
        {loading ? null : canOpen ? <ContractSettingsPanel /> : <p className="text-[13px] text-[#647189]">无合同设置权限</p>}
      </div>
    </AppShell>
  );
}

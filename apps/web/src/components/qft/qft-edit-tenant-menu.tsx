'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AUTH_CODES } from '@mengine/contracts';
import { ChevronDown, Edit3 } from 'lucide-react';
import { useAuth } from '@/components/auth-provider';
import { RegisterTenantModal } from '@/components/property/register-tenant-modal';
import type { QftRoomDetailModalData } from './qft-room-detail-types';

const TENANT_UPDATE_AUTH_CODES = new Map<string, readonly string[]>([
  ['WHOLE', [AUTH_CODES.WHOLE_TENANT_UPDATE, AUTH_CODES.WHOLE_HOUSING_TENANT_UPDATE]],
  ['JOINT', [AUTH_CODES.JOINT_TENANT_UPDATE, AUTH_CODES.JOINT_HOUSING_TENANT_UPDATE]],
  ['CENTRALIZED', [AUTH_CODES.FOCUS_TENANT_UPDATE, AUTH_CODES.FOCUS_HOUSING_TENANT_UPDATE]],
]);

interface QftEditTenantMenuProps {
  businessType: QftRoomDetailModalData['businessType'];
  tenantContract: QftRoomDetailModalData['roomInfo']['tenantContract'];
  onSuccess: () => void;
}

export function QftEditTenantMenu({ businessType, tenantContract, onSuccess }: QftEditTenantMenuProps) {
  const { hasPermission } = useAuth();
  if (!tenantContract || !TENANT_UPDATE_AUTH_CODES.get(businessType)?.some(hasPermission)) return null;

  return <EditTenantMenu key={tenantContract.id} contractId={tenantContract.id} onSuccess={onSuccess} />;
}

function EditTenantMenu({ contractId, onSuccess }: { contractId: string; onSuccess: () => void }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [mode, setMode] = useState<'edit' | 'perfect' | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!menuOpen) return;

    const handleClick = (event: MouseEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // 先关闭下拉菜单，避免详情弹窗也收到 Escape。
      event.stopImmediatePropagation();
      setMenuOpen(false);
      triggerRef.current?.focus();
    };

    document.addEventListener('click', handleClick, true);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('click', handleClick, true);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [menuOpen]);

  const openForm = (nextMode: 'edit' | 'perfect') => {
    setMenuOpen(false);
    triggerRef.current?.focus();
    setMode(nextMode);
  };

  return (
    <div
      ref={menuRef}
      className="relative"
      onKeyDown={(event) => {
        // 表单忙时会忽略 Escape，避免这次按键继续关闭背后的详情。
        if (mode && event.key === 'Escape') event.stopPropagation();
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((open) => !open)}
        className="mw-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-medium text-[#245ce5]"
      >
        <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
        <span>编辑租客</span>
        <ChevronDown className="h-3 w-3" aria-hidden="true" />
      </button>
      {menuOpen && (
        <div className="mw-popover absolute right-0 top-9 z-50 w-32 p-1 text-[12px]">
          <button
            type="button"
            onClick={() => openForm('edit')}
            className="flex w-full rounded-md px-2.5 py-1.5 text-left text-[#191b2e] hover:bg-[#f3f6fa]"
          >
            修改租客
          </button>
          <button
            type="button"
            onClick={() => openForm('perfect')}
            className="flex w-full rounded-md px-2.5 py-1.5 text-left text-[#245ce5] hover:bg-[#eef4ff]"
          >
            完善租客
          </button>
        </div>
      )}
      {mode && (
        <RegisterTenantModal
          open
          mode={mode}
          contractId={contractId}
          onClose={() => setMode(null)}
          onSuccess={() => {
            setMode(null);
            onSuccess();
          }}
        />
      )}
    </div>
  );
}

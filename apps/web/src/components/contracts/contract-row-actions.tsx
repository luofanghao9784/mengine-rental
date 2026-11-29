'use client';

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ContractRowActionDecision } from '@mengine/domain-rules';

export function ContractRowActions({
  decision,
  canSign,
  canCheckout,
  canRenew,
  canEdit,
  variant = 'default',
  uploadLabel = '上传（待接入）',
  onSign,
  onView,
  onUpload,
  onCheckout,
  onExchange,
  onRenew,
  onRemove,
  onMore,
}: {
  decision: ContractRowActionDecision;
  canSign: boolean;
  canCheckout: boolean;
  canRenew: boolean;
  canEdit: boolean;
  /** 房东列表按 F2：更多菜单含「上传 / 退房 / 续约 / 更多」，没有换房。 */
  variant?: 'default' | 'landlord';
  uploadLabel?: string;
  onSign: () => void;
  onView: () => void;
  onUpload: () => void;
  onCheckout: () => void;
  onExchange: () => void;
  onRenew: () => void;
  onRemove: () => void;
  onMore?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const [menuBox, setMenuBox] = useState<{ top: number; right: number } | null>(null);
  useEffect(() => {
    if (!open) return undefined;
    const place = () => {
      const rect = moreRef.current?.getBoundingClientRect();
      if (!rect) return;
      setMenuBox({ top: rect.bottom + 4, right: Math.max(8, window.innerWidth - rect.right) });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);
  const more: Array<{ label: string; onClick: () => void }> = [];
  const landlord = variant === 'landlord';
  if (landlord && decision.upload && canSign) more.push({ label: '上传', onClick: onUpload });
  if (decision.checkout && canCheckout) more.push({ label: '退房', onClick: onCheckout });
  if (!landlord && decision.exchange && canCheckout) more.push({ label: '换房', onClick: onExchange });
  if (decision.renew && canRenew) more.push({ label: '续约', onClick: onRenew });
  if (decision.remove && canEdit) more.push({ label: '删除（待接入）', onClick: onRemove });
  if (landlord && more.length > 0) more.push({ label: '更多', onClick: onMore ?? (() => undefined) });

  const primary = decision.sign && canSign
    ? { label: '签字', onClick: onSign }
      : decision.upload && canSign
      ? { label: uploadLabel, onClick: onUpload }
      : decision.view
        ? { label: '查看', onClick: onView }
        : null;

  return (
    <div className="flex items-center justify-end gap-1.5">
      {decision.pendingCollection && <span className="text-[11px] text-[#8b8fa3]">待采集</span>}
      {primary && (
        <button type="button" onClick={primary.onClick} className="mw-qft-btn-view">
          {primary.label}
        </button>
      )}
      {more.length > 0 && (
        <div className="relative">
          <button
            ref={moreRef}
            type="button"
            onClick={() => setOpen((value) => !value)}
            className="mw-qft-btn-more"
          >
            更多
          </button>
          {open && menuBox && createPortal(
            <div
              data-row-menu
              style={{ top: menuBox.top, right: menuBox.right }}
              className="fixed z-40 w-24 rounded-[8px] border border-[#dce4ec] bg-white p-1 text-[12px] shadow-lg"
            >
              {more.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    item.onClick();
                  }}
                  className="block w-full rounded-[6px] px-2 py-1 text-left hover:bg-[#f3f6fa]"
                >
                  {item.label}
                </button>
              ))}
            </div>,
            document.body,
          )}
        </div>
      )}
    </div>
  );
}

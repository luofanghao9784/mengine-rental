'use client';

import React, { useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';

export interface WorkOrderMoreMenuProps {
  anchorRef: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onBatchDelete: () => void;
}

const MENU_WIDTH = 128;
const MENU_HEIGHT = 112;

/**
 * 表格容器 overflow:auto 会裁掉单元格里的绝对定位菜单。
 * 菜单挂到 document.body，按按钮位置用 fixed 摆放，避免只露出「删除」。
 */
export function WorkOrderMoreMenu({
  anchorRef,
  onClose,
  onEdit,
  onDelete,
  onBatchDelete,
}: WorkOrderMoreMenuProps) {
  const [box, setBox] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    const place = () => {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const left = Math.max(8, Math.min(rect.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 8));
      const below = rect.bottom + 4;
      const top = below + MENU_HEIGHT > window.innerHeight ? Math.max(8, rect.top - MENU_HEIGHT - 4) : below;
      setBox({ top, left });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [anchorRef]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    const onPointer = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (anchorRef.current?.contains(target)) return;
      const menu = document.getElementById('work-order-more-menu');
      if (menu?.contains(target)) return;
      onClose();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onPointer);
    };
  }, [anchorRef, onClose]);

  const menu = (
    <div
      id="work-order-more-menu"
      role="menu"
      aria-label="其他操作"
      className="mw-popover fixed z-50 w-32 p-1.5 text-[12px]"
      style={box ?? { top: 0, left: 0 }}
    >
      <button type="button" role="menuitem" onClick={onEdit} className="flex w-full rounded-[6px] px-2.5 py-1.5 text-left text-[#191b2e] hover:bg-[#f2f5fb]">
        修改
      </button>
      <button type="button" role="menuitem" onClick={onDelete} className="flex w-full rounded-[6px] px-2.5 py-1.5 text-left text-[#a43e42] hover:bg-[#fff6f5]">
        删除
      </button>
      <button type="button" role="menuitem" onClick={onBatchDelete} className="flex w-full rounded-[6px] px-2.5 py-1.5 text-left text-[#191b2e] hover:bg-[#f2f5fb]">
        批量删除
      </button>
    </div>
  );

  if (typeof document === 'undefined') return null;
  return createPortal(menu, document.body);
}

'use client';

import React, { useState } from 'react';
import { PATROL_ROOM_ITEM_PRESET } from './patrol-types';

/**
 * 巡房事项配置页内容未采集。这里只沿用现有检查项，并标明待采集。
 */
export function PatrolItemsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [items, setItems] = useState('智能门锁电量\n水电燃气阀门安全\n卫生洁净度');
  if (!open) return null;
  return (
    <dialog open className="mw-qft-dialog" data-testid="patrol-items-dialog">
      <form
        className="flex w-[520px] max-w-[92vw] flex-col gap-3 p-5"
        onSubmit={(event) => {
          event.preventDefault();
          onClose();
        }}
      >
        <h2 className="text-[15px] font-semibold text-[#191b2e]">巡房事项</h2>
        <p className="text-[12px] text-[#8b8fa3]">配置页内容待采集，暂沿用现有检查项。房间事项预设只有「{PATROL_ROOM_ITEM_PRESET}」。</p>
        <label className="flex flex-col gap-1 text-[12px] text-[#526077]">
          房间巡房事项
          <select className="mw-input" defaultValue={PATROL_ROOM_ITEM_PRESET} aria-label="房间巡房事项">
            <option value={PATROL_ROOM_ITEM_PRESET}>{PATROL_ROOM_ITEM_PRESET}</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-[#526077]">
          集中公区巡房事项
          <input className="mw-input" placeholder="待采集" aria-label="集中公区巡房事项" readOnly />
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-[#526077]">
          现有检查项
          <textarea className="mw-input min-h-24" value={items} onChange={(event) => setItems(event.target.value)} />
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" className="mw-btn mw-btn-outline" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="mw-btn mw-btn-primary">
            确认
          </button>
        </div>
      </form>
    </dialog>
  );
}

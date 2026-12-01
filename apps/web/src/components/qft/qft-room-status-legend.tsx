import React from 'react';
import { QFT_ROOM_STATUS_LEGEND } from './qft-rent-shell-config';

/**
 * 房态图例（batch-A 第 3 节原文）。
 *
 * 角标与说明逐项对齐：
 * 欠 / 支 / 快 / 已 / 收、退 / 转 / 换 / 续、轻托管 / 短租 / 定 / 冻。
 * 「支」与「收」的说明文字采集原文相同，均为「未来应收房租天数」；
 * 疑似站点笔误，本任务按原文保留。
 */
export function QftRoomStatusLegend({ businessType }: { businessType: 'WHOLE' | 'JOINT' | 'CENTRALIZED' }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1.5" aria-label="房态图例">
      {QFT_ROOM_STATUS_LEGEND.map((item) => (
        <li
          key={item.key}
          data-legend-key={item.key}
          className="inline-flex items-center gap-1.5 text-[11.5px] text-[#4f5368]"
        >
          <span
            className={`inline-flex min-w-[24px] items-center justify-center rounded px-1.5 py-0.5 text-[10.5px] font-medium ${item.badgeClassName}`}
          >
            {item.badge}
          </span>
          <span>{item.note}</span>
        </li>
      ))}
      <li className="text-[10.5px] text-[#8b8fa3]">
        {businessType === 'JOINT' ? '合租卡片按房间逐间展示' : '卡片角标与实卡状态按图例对照'}
      </li>
    </ul>
  );
}
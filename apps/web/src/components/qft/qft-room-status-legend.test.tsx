import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { QftRoomStatusLegend } from './qft-room-status-legend';

describe('房态图例（9.6 D16）', () => {
  it('集中房态图渲染全部已采角标与说明，支/收说明相同', () => {
    const html = renderToStaticMarkup(<QftRoomStatusLegend businessType="CENTRALIZED" />);
    for (const badge of ['欠', '支', '快', '已', '收', '合/1年', '退', '转', '换', '续', '轻托管', '短租', '定', '冻']) {
      expect(html.match(new RegExp(`<span[^>]*>${badge}</span>`))).not.toBeNull();
    }
    expect(html.match(/<span>租客欠款逾期天数<\/span>/g)).toHaveLength(1);
    expect(html.match(/<span>租客快到期天数<\/span>/g)).toHaveLength(1);
    expect(html.match(/<span>租客已到期天数<\/span>/g)).toHaveLength(1);
    // 「支」与「收」同为「未来应收房租天数」，原文如此。
    expect((html.match(/未来应收房租天数/g) ?? []).length).toBe(2);
    expect(html).not.toMatch(/待补图例/);
    expect(html).not.toMatch(/色块待补/);
  });
});
import { describe, expect, it } from 'vitest';
import {
  DECORATION_STATE_LABELS,
  resolveDecorationStateLabel,
} from './property-labels';

describe('装修状态中文映射', () => {
  it('列表展示精装/简装/毛坯/新装待配置，不露出 FINE/ROUGH 等内部值', () => {
    expect(resolveDecorationStateLabel('FINE')).toBe('精装');
    expect(resolveDecorationStateLabel('SIMPLE')).toBe('简装');
    expect(resolveDecorationStateLabel('ROUGH')).toBe('毛坯');
    expect(resolveDecorationStateLabel('NEW')).toBe('新装待配置');
    expect(DECORATION_STATE_LABELS.FINE).toBe('精装');
    expect(DECORATION_STATE_LABELS.ROUGH).toBe('毛坯');
  });

  it('缺失显示「—」，未知码原样保留', () => {
    expect(resolveDecorationStateLabel(null)).toBe('—');
    expect(resolveDecorationStateLabel(undefined)).toBe('—');
    expect(resolveDecorationStateLabel('')).toBe('—');
    expect(resolveDecorationStateLabel('CUSTOM')).toBe('CUSTOM');
  });
});
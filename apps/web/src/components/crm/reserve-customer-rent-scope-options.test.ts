import { describe, expect, it } from 'vitest';
import { buildReserveCustomerRentScopeOptions } from './reserve-customer-columns';

/** B9：选项列表纯函数单测（MF6 探针改 true → 至少 2 条变红）。 */
describe('buildReserveCustomerRentScopeOptions（B9 / N15 / N20 / MF6）', () => {
  it('录入弹窗只有整租 / 合租 / 不限', () => {
    const opts = buildReserveCustomerRentScopeOptions('create');
    expect(opts.map((o) => o.value)).toEqual(['WHOLE', 'JOINT', 'ANY']);
    expect(opts.some((o) => o.label === '集中（旧口径）')).toBe(false);
  });

  it('MF6：baseline 整租、表单 rentScope 为 CENTRALIZED 时选项仍不含集中（旧口径）', () => {
    void ('CENTRALIZED' as const);
    const opts = buildReserveCustomerRentScopeOptions('edit', 'WHOLE');
    expect(opts.map((o) => o.value)).toEqual(['WHOLE', 'JOINT', 'ANY']);
    expect(opts.some((o) => o.value === 'CENTRALIZED')).toBe(false);
  });

  it('编辑 baseline 合租时选项不含集中（旧口径）', () => {
    const opts = buildReserveCustomerRentScopeOptions('edit', 'JOINT');
    expect(opts.some((o) => o.value === 'CENTRALIZED')).toBe(false);
  });

  it('编辑 baseline 为集中（旧口径）时选项含 CENTRALIZED', () => {
    const opts = buildReserveCustomerRentScopeOptions('edit', 'CENTRALIZED');
    expect(opts.some((o) => o.value === 'CENTRALIZED' && o.label === '集中（旧口径）')).toBe(true);
  });

  it('N15：baseline 集中、表单已切整租时选项仍含集中（不读当前表单值）', () => {
    const opts = buildReserveCustomerRentScopeOptions('edit', 'CENTRALIZED');
    expect(opts.some((o) => o.value === 'CENTRALIZED')).toBe(true);
  });
});
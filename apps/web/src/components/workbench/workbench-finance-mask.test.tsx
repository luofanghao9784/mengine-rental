// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { REDACTED_MONEY as mask } from '@mengine/domain-rules/redacted-money';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WorkbenchCardRenderer, type WorkbenchCardActions } from './workbench-cards';
import { FinanceReminderDetailModal } from './workbench-modals';
import type { WorkbenchOverviewData } from './workbench-types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
type Analytics = WorkbenchOverviewData['financeAnalytics'];
const actions: WorkbenchCardActions = {
  futureRecvDays: 4, futurePayDays: 4, onChangeFutureRecvDays: vi.fn(), onChangeFuturePayDays: vi.fn(),
  onRemoveCard: vi.fn(), onOpenReminderModal: vi.fn(), onOpenPerformanceModal: vi.fn(), onOpenVacancyModal: vi.fn(),
  onOpenTodosModal: vi.fn(), onOpenAnnouncementsModal: vi.fn(),
};
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement('div');
  root = createRoot(host);
  vi.stubGlobal('Number', new Proxy(Number, {
    apply(target, self, args) {
      if (args[0] === mask) throw new Error('受限金额进入 Number');
      return Reflect.apply(target, self, args);
    },
  }));
});
afterEach(() => { act(() => root.unmount()); vi.unstubAllGlobals(); });

function card(id: string, financeAnalytics: Partial<Analytics>, kpis = {}) {
  const data = { financeAnalytics, kpis } as WorkbenchOverviewData;
  act(() => root.render(<WorkbenchCardRenderer cardId={id} data={data} actions={actions} />));
}
function click(label: string) {
  const button = [...host.querySelectorAll('button')].find(b => b.textContent === label);
  expect(button, label).toBeDefined();
  act(() => button!.click());
}

it('月卡收支各格区分受限和真零，全权时恢复 20:80 环图', () => {
  const restricted = { total: mask, settled: mask, unsettled: mask, badDebt: '0.00' };
  card('month_recv_pay', { monthReceivable: restricted, monthPayable: restricted });
  for (const [tab, paid, debt] of [['本月应收', '已收', '未收'], ['本月应支', '已支', '未支']]) {
    click(tab);
    for (const text of [`总: ${mask}`, `未结: ${mask}`, `${paid}${mask}`, `${debt}${mask}`, '坏账0']) {
      expect(host.textContent).toContain(text);
    }
    const monthContent = host.firstElementChild!.lastElementChild!;
    expect(monthContent.querySelector('circle')).toBeNull();
    expect(host.textContent).not.toMatch(/NaN|%/);
  }
  card('month_recv_pay', { monthPayable: { total: '100.00', settled: '20.00', unsettled: '80.00', badDebt: '0.00' } });
  expect(host.querySelectorAll('circle[stroke-dasharray]')).toHaveLength(2);
  expect(host.textContent).toContain('未支 80%');
});

it.each([['due_recv', 'dueReceivableAmount', 'dueRecv'], ['due_pay', 'duePayableAmount', 'duePay'],
  ['future_recv', 'futureReceivableAmount', 'futureRecv'], ['future_pay', 'futurePayableAmount', 'futurePay'],
  ['overdue_tenant', 'overdueTenantDebtAmount', 'overdueTenant'], ['overdue_landlord', 'overdueLandlordDebtAmount', 'duePay']])(
  'KPI %s 卡头保留占位和详情入口', (id, key, tab) => {
    card(`kpi_${id}`, {}, { [key]: mask });
    expect(host.textContent).toContain(`¥${mask}`);
    expect(host.textContent).not.toMatch(/0\.00|NaN/);
    click('详情>');
    expect(actions.onOpenReminderModal).toHaveBeenLastCalledWith(tab);
  });

it('到期和逾期收支账龄逐格展示，四天总额及每日独立', () => {
  const aging = { totalAmount: mask, todayAmount: mask, d1_3Amount: '0.00', d4_10Amount: '80.00', d10plusAmount: mask };
  for (const [id, tabs] of [
    ['due_recv_pay_aging', ['已到期应收', '已到期应付']], ['overdue_aging', ['租客已逾期欠款', '房东已逾期欠款']],
  ] as const) {
    card(id, { dueReceivableAging: aging, duePayableAging: aging, overdueTenantAging: aging, overdueLandlordAging: aging });
    for (const tab of tabs) {
      click(tab);
      expect(host.textContent?.split(mask)).toHaveLength(4);
      expect(host.textContent).toContain('今日到期' + mask);
      expect(host.textContent).toContain('逾期1-3天0.00元');
      expect(host.textContent).toContain('逾期4-10天80.00元');
    }
  }
  const days = { total: mask, days: [mask, '0.00', '80.00', mask].map((amount, i) => ({ label: `第${i+1}天`, date: `2032-01-0${i+2}`, amount })) };
  card('future_4d_finance', { future4DaysRecv: days, future4DaysPay: days });
  for (const tab of ['未来4天应收', '未来4天应付']) {
    click(tab);
    expect(host.textContent?.split(mask)).toHaveLength(4);
    expect(host.textContent).toContain(`第1天${mask}第2天0.00元第3天80.00元第4天${mask}`);
  }
});

it('四月预测按所选方向与日期决定是否绘图，保留可见月的元值', () => {
  const months = [1, 2, 3, 4].map((i): Analytics['future4MonthsRecv'][number] => ({ month: `2032-0${i}`, label: `${i}月`,
    byTradeDate: i === 1 ? mask : 80, byValidDate: i === 2 ? mask : 12345.67 }));
  card('future_4m_finance', { future4MonthsRecv: months, future4MonthsPay: months });
  for (const tab of ['未来4个月应收分析', '未来4个月应支分析']) {
    click(tab);
    for (const [mode, first, second] of [['应收时间', mask, '80.00元'], ['有效期时间', '12345.67元', mask]]) {
      click(mode);
      expect(host.textContent).toContain(`1月${first}2月${second}`);
      expect(host.textContent).not.toMatch(/单位: 万|NaN/);
      expect(host.querySelector('[style*="height:"]')).toBeNull();
    }
  }
  card('future_4m_finance', { future4MonthsPay: months.map(m => ({ ...m, byValidDate: 20000, byTradeDate: 10000 })) });
  expect(host.textContent).toContain('单位: 万');
  expect(host.querySelectorAll('[style*="height:"]')).toHaveLength(4);
});

it.each([mask, '80.00'])('累计定金和五个提醒页签按同一账单号显示 %s', amount => {
  card('deposit_stats', { depositStats: { tenantDepositHeld: '0.00', landlordDepositPaid: '0.00', earnestTotal: amount, earnestBillCount: 1 } });
  expect(host.textContent).toContain(`累计定金账单总额¥${amount} (1笔)`);
  const row = (key: string) => [{ id: `测试-勿用-${key}`, billCode: `测试-勿用-单号-${key}`, amount }];
  const reminderLists: Analytics['reminderLists'] = {
    dueRecv: row('dueRecv'), duePay: row('duePay'), overdueTenant: row('overdueTenant'), futureRecv: row('futureRecv'), futurePay: row('futurePay'),
    expiredTenant: [], todayExpireTenant: [], future30dTenant: [],
  };
  const data = { financeAnalytics: { reminderLists } } as WorkbenchOverviewData;
  act(() => root.render(<FinanceReminderDetailModal open data={data} initialTab="dueRecv" onClose={vi.fn()} />));
  for (const [key, label] of [['dueRecv', '已到期应收'], ['duePay', '已到期应支'], ['overdueTenant', '已逾期租客欠款'],
    ['futureRecv', '未来应收'], ['futurePay', '未来应支']]) {
    click(`${label} (1)`);
    const cells = host.querySelectorAll('tbody tr td');
    expect(cells[0].textContent).toBe(`测试-勿用-单号-${key}`);
    expect(cells[4].textContent).toBe(`¥${amount}`);
  }
});

// @vitest-environment jsdom

import React from 'react';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QftRoomDetailModal } from './qft-room-detail-modal';
import {
  FINANCE_ACTIONS,
  FINANCE_FILTER_LABELS,
  QFT_ARREARS_COLUMNS,
  QFT_FINANCE_EMPTY_TEXT,
  QFT_FINANCE_FLOW_COLUMNS,
  QFT_NO_TENANT_ARREARS_TEXT,
  QFT_NO_TENANT_OTHER_PLAN_TEXT,
  QFT_OTHER_PLAN_COLUMNS,
} from './qft-room-detail-finance';
import type { QftRoomDetailTabKey } from './qft-room-detail-tabs';

const apiRequest = vi.hoisted(() => vi.fn());

const state = vi.hoisted(() => ({
  hasTenant: true,
  roomInfoMissing: false,
  tenantMissing: false,
  otherPlans: 0,
  financeFlows: 0,
  arrears: 0,
  maskedBill: false,
}));

vi.mock('@/lib/api', () => ({ apiRequest }));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ hasPermission: () => true }),
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({
    data: {
      modalTitle: '示例小区A-1栋0101',
      roomId: '00000000-0000-4000-8000-000000000001',
      businessType: 'WHOLE',
      leaseState: state.hasTenant ? 'LEASED' : 'VACANT',
      tenantIntent: {
        treatCheckOut: false,
        treatSublease: false,
        treatBarter: false,
        treatRenew: false,
      },
      roomInfo: state.roomInfoMissing
        ? undefined
        : {
            tenantContract: null,
            basic: {},
            tenant: state.tenantMissing
              ? undefined
              : {
                  tenantNature: state.hasTenant ? 'PERSONAL' : '-',
                  tenantName: state.hasTenant ? '张三' : '—',
                },
            billReminder: { nextRentCollectionDate: '—' },
            lease: null,
            remark: '—',
            internalRemark: '—',
          },
      tenantBills: state.maskedBill
        ? [
            {
              id: 'bill-masked',
              paymentIndex: '第1期',
              receivableDate: '2026-01-01',
              validityPeriod: '—',
              rentReceivable: '***',
              otherReceivable: '***',
              overdueFee: '***',
              receivableAmount: '***',
              collectionStatus: '未收',
              receivedAmount: '***',
              collectionTrail: '—',
            },
          ]
        : [],
      billToolbarSummary: null,
      followUps: [],
      memos: [],
      depositBills: [],
      contracts: [],
      rightRail: {
        photoCount: 0,
        videoCount: 0,
        docCount: 0,
        earnestLabel: '未设置',
        pricingAmount: '0.00',
        checkoutLabel: '—',
        lockLabel: '未安装',
        coldWaterLabel: '未安装',
        hotWaterLabel: '未安装',
        landlordLabel: '未设置',
        media: { photos: [], videos: [], docs: [] },
        landlordInfo: { communityName: '示例小区A', doorNumber: '0101', houseCode: 'DEMO-01' },
        smartDevices: [],
      },
      tabCounts: {
        other_plans: state.otherPlans,
        finance_flows: state.financeFlows,
        arrears: state.arrears,
      },
      placeholderTabs: [],
    },
    isLoading: false,
    error: null,
  }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

let container: HTMLDivElement;
let root: Root;

function normalizeText(value: string | null | undefined) {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

function resetState() {
  state.hasTenant = true;
  state.roomInfoMissing = false;
  state.tenantMissing = false;
  state.otherPlans = 0;
  state.financeFlows = 0;
  state.arrears = 0;
  state.maskedBill = false;
}

function renderModal(initialTab: QftRoomDetailTabKey) {
  act(() => {
    root.render(
      <QftRoomDetailModal
        roomId="00000000-0000-4000-8000-000000000001"
        initialTab={initialTab}
        onClose={vi.fn()}
      />,
    );
  });
}

function columnLabels(tableKey: string) {
  const table = container.querySelector<HTMLTableElement>(`[data-qft-finance-table="${tableKey}"]`);
  return Array.from(table?.querySelectorAll('th') ?? []).map((th) => (th.textContent ?? '').trim());
}

beforeEach(() => {
  resetState();
  vi.clearAllMocks();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('房间详情 · 其他收支计划', () => {
  it('列头顺序与 batch-B 第 1 节一致', () => {
    renderModal('other_plans');
    expect(QFT_OTHER_PLAN_COLUMNS).toEqual([
      '计划类型',
      '收入/支出种类',
      '收入/支出原因',
      '应缴时间',
      '有效期',
      '缴费方式',
      '应收付金额',
      '审核',
      '是否收付款',
      '实收付金额',
      '备注',
      '操作',
    ]);
    expect(columnLabels('other_plans')).toEqual([...QFT_OTHER_PLAN_COLUMNS]);
  });

  it('无租客时逐字展示拦截原文，分页为第 1 页/共 0 条/前往/确认', () => {
    state.hasTenant = false;
    renderModal('other_plans');
    const empty = container.querySelector('[data-qft-empty="no-tenant"]');
    expect(empty?.textContent?.trim()).toBe(QFT_NO_TENANT_OTHER_PLAN_TEXT);
    expect(empty?.textContent?.trim()).toBe('该房间下无租客，无法添加其他收支计划！');

    const paginationText = normalizeText(
      container.querySelector('[data-qft-pagination="other_plans"]')?.textContent,
    );
    expect(paginationText.match(/第 \d+ 页\/共 \d+ 条/)?.[0]).toBe('第 1 页/共 0 条');
    expect(paginationText.includes('前往')).toBe(true);
    expect(paginationText.includes('确认')).toBe(true);
  });

  it('有租客但无明细时展示暂无数据，有计数时标待采集而不伪装成空态', () => {
    renderModal('other_plans');
    expect(container.querySelector('[data-qft-empty="empty"]')?.textContent?.trim()).toBe(
      QFT_FINANCE_EMPTY_TEXT,
    );

    state.otherPlans = 2;
    renderModal('other_plans');
    expect(container.querySelector('[data-qft-pending="true"]')?.textContent?.trim()).toBe(
      '已采集到 2 条计数，明细字段待采集',
    );
    expect(container.querySelector('[data-qft-empty]')).toBeNull();
  });
});

describe('房间详情 · 财务记录', () => {
  it('列头顺序与 batch-B 第 1 节一致，且不出现更早条目的房间号列', () => {
    renderModal('finance_flows');
    expect(QFT_FINANCE_FLOW_COLUMNS).toEqual([
      '收付款人',
      '流水来源',
      '入账日期',
      '应收支时间',
      '登记日期',
      '交易方式',
      '收支账号',
      '逾期费',
      '应收付金额',
      '实收付金额',
      '备注',
      '审核',
      '复核',
      '出纳',
      '操作',
    ]);
    const labels = columnLabels('finance_flows');
    expect(labels).toEqual([...QFT_FINANCE_FLOW_COLUMNS]);
    expect(labels.includes('房间号')).toBe(false);
  });

  it('已采筛选、查看方式选项和按钮文案齐全', () => {
    renderModal('finance_flows');
    const labels = Array.from(container.querySelectorAll('[data-qft-filter-label]')).map((el) =>
      el.getAttribute('data-qft-filter-label'),
    );
    expect(labels).toEqual([...FINANCE_FILTER_LABELS]);
    expect(labels).toEqual(['性质', '日期范围', '交易方式', '备注', '查看方式', '门牌号', '种类原因']);

    const nature = container.querySelector<HTMLSelectElement>('select[aria-label="性质"]');
    expect(Array.from(nature?.options ?? []).map((option) => (option.textContent ?? '').trim())).toEqual([
      '全部',
      '收入',
      '支出',
    ]);
    const viewMode = container.querySelector<HTMLSelectElement>('select[aria-label="查看方式"]');
    expect(Array.from(viewMode?.options ?? []).map((option) => (option.textContent ?? '').trim())).toEqual([
      '汇总',
      '明细',
    ]);
    expect(normalizeText(container.querySelector('[data-qft-filter="日期范围"]')?.textContent).includes('至')).toBe(
      true,
    );

    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-qft-finance-action]'));
    expect(buttons.map((button) => (button.textContent ?? '').trim())).toEqual(
      FINANCE_ACTIONS.map((action) => action.label),
    );
    expect(buttons.map((button) => (button.textContent ?? '').trim())).toEqual([
      '搜索',
      '重置',
      '全部展开',
      '导出汇总',
    ]);
  });

  it('空态为暂无数据，底栏按已采原文展示实付元与余额 0 元', () => {
    renderModal('finance_flows');
    expect(container.querySelector('[data-qft-empty="empty"]')?.textContent?.trim()).toBe(
      '暂无数据',
    );
    const footer = Array.from(container.querySelectorAll('[data-qft-finance-footer-item]')).map((el) =>
      (el.textContent ?? '').trim(),
    );
    expect(footer).toEqual(['实付元', '余额 0 元']);
  });

  it('全部展开与导出汇总保持待采集禁用，点击不发任何请求', () => {
    renderModal('finance_flows');
    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-qft-finance-action]'));
    for (const button of buttons) {
      expect(button.disabled).toBe(true);
      expect(button.getAttribute('title')).toBe('待采集');
      act(() => button.click());
    }
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('有计数但明细未采时只显示待采集计数，不编造流水行', () => {
    state.financeFlows = 3;
    renderModal('finance_flows');
    expect(container.querySelector('[data-qft-pending="true"]')?.textContent?.trim()).toBe(
      '已采集到 3 条计数，明细字段待采集',
    );
    expect(container.querySelector('[data-qft-empty]')).toBeNull();
  });
});

describe('房间详情 · 欠款记录', () => {
  it('列头顺序与 batch-B 第 1 节一致，金额列为全角括号可见文案', () => {
    renderModal('arrears');
    expect(QFT_ARREARS_COLUMNS).toEqual([
      '欠款类型',
      '姓名',
      '身份',
      '欠款时间',
      '还款期限',
      '欠款说明',
      '欠款总金额（元）',
      '剩余欠款（元）',
      '录入人员',
      '还款状态',
      '其他操作',
    ]);
    expect(columnLabels('arrears')).toEqual([...QFT_ARREARS_COLUMNS]);
  });

  it('无租客时逐字展示拦截原文', () => {
    state.hasTenant = false;
    renderModal('arrears');
    const empty = container.querySelector('[data-qft-empty="no-tenant"]');
    expect(empty?.textContent?.trim()).toBe(QFT_NO_TENANT_ARREARS_TEXT);
    expect(empty?.textContent?.trim()).toBe('该房间下无租客，暂无欠款记录！');
  });

  it('有计数但明细未采时只显示待采集计数', () => {
    state.arrears = 4;
    renderModal('arrears');
    expect(container.querySelector('[data-qft-pending="true"]')?.textContent?.trim()).toBe(
      '已采集到 4 条计数，明细字段待采集',
    );
  });
});

describe('房间详情 · roomInfo/tenant 未就绪', () => {
  const missingRoomInfo = () => {
    state.roomInfoMissing = true;
  };
  const missingTenant = () => {
    state.tenantMissing = true;
  };

  it.each([
    { label: '缺少 roomInfo', prepare: missingRoomInfo },
    { label: '缺少 tenant', prepare: missingTenant },
  ])('data 已返回但$label时打开弹窗不崩溃，也不误判无租客', ({ prepare }) => {
    prepare();
    state.arrears = 2;
    renderModal('arrears');
    expect(container.textContent).toContain('欠款类型');
    expect(container.querySelector('[data-qft-empty="no-tenant"]')).toBeNull();
    expect(container.textContent).not.toContain(QFT_NO_TENANT_ARREARS_TEXT);
    expect(container.querySelector('[data-qft-pending="true"]')?.textContent?.trim()).toBe(
      '已采集到 2 条计数，明细字段待采集',
    );
  });

  it('缺少 roomInfo 时其他收支计划不展示无租客拦截，落回暂无数据', () => {
    state.roomInfoMissing = true;
    renderModal('other_plans');
    expect(container.textContent).toContain(QFT_OTHER_PLAN_COLUMNS[0]);
    expect(container.querySelector('[data-qft-empty="no-tenant"]')).toBeNull();
    expect(container.textContent).not.toContain(QFT_NO_TENANT_OTHER_PLAN_TEXT);
    expect(container.querySelector('[data-qft-empty="empty"]')?.textContent?.trim()).toBe(
      QFT_FINANCE_EMPTY_TEXT,
    );
  });
});

describe('房间详情 · 金额快照', () => {
  it('接口已打码的 *** 原样展示，不在前端重算', () => {
    state.maskedBill = true;
    renderModal('tenant_bills');
    const row = container.querySelector<HTMLTableRowElement>('[data-qft-finance-panel] tbody tr');
    const tenantBillRow = row ?? container.querySelector<HTMLTableRowElement>('table tbody tr');
    const cells = Array.from(tenantBillRow?.querySelectorAll('td') ?? []);
    expect(cells[6]?.textContent?.trim()).toBe('***');
    expect(cells[3]?.textContent?.trim()).toBe('***');
  });
});

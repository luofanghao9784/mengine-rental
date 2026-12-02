// @vitest-environment jsdom

import React from 'react';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_CODES } from '@mengine/contracts';
import { QftRoomDetailModal } from './qft-room-detail-modal';
import {
  QFT_CONTRACT_COLUMNS,
  QFT_CONTRACT_TIP,
  QFT_DEPOSIT_COLUMNS,
  QFT_EARLIER_RECORDS_EMPTY_TEXT,
  QFT_FOLLOW_UP_COLUMNS,
  QFT_MEMO_COLUMNS,
} from './qft-room-detail-earlier-records';
import type { QftRoomDetailTabKey } from './qft-room-detail-tabs';

const apiRequest = vi.hoisted(() => vi.fn());

const state = vi.hoisted(() => ({
  filled: true,
  roomInfoMissing: false,
  canWriteHousing: true,
}));

vi.mock('@/lib/api', () => ({ apiRequest }));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    hasPermission: (code: string) => code === AUTH_CODES.LEASE_HOUSING_WRITE ? state.canWriteHousing : true,
  }),
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({
    data: {
      modalTitle: '示例小区A-1栋0101',
      roomId: '00000000-0000-4000-8000-000000000001',
      businessType: 'WHOLE',
      leaseState: 'LEASED',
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
            tenant: { tenantNature: 'PERSONAL', tenantName: '张三' },
            billReminder: { nextRentCollectionDate: '—' },
            lease: null,
            remark: '—',
            internalRemark: '—',
          },
      tenantBills: [],
      billToolbarSummary: null,
      followUps: state.filled
        ? [
            {
              id: 'follow-1',
              followedAt: '2026-01-02T03:04:00Z',
              followerName: '李四',
              followTarget: '房间',
              followMatter: 'RENTER_RENEW',
              remark: '备注内容A',
              followResult: '已联系',
              audio: '有',
              image: '无',
            },
          ]
        : [],
      memos: state.filled
        ? [
            {
              id: 'memo-1',
              registeredAt: '2026-01-03T04:05:00Z',
              memoTarget: '租客',
              memoContent: '备忘内容A',
              registrarName: '王五',
              status: '待处理',
              isCompleted: false,
            },
          ]
        : [],
      depositBills: state.filled
        ? [
            {
              id: 'dep-1',
              billCode: 'DEP-001',
              tradeDirection: 'RECEIVABLE',
              counterpartyName: '意向客王某',
              tradeDate: '2026-02-01',
              receivableAmount: '1000.00',
              realAmount: '1000.00',
              debtAmount: '0.00',
              billStatus: 'SETTLED',
              sourceType: 'DEPOSIT_EARNEST',
              itemSummary: '定金',
              billTerm: '2026-03-01',
            },
          ]
        : [],
      contracts: state.filled
        ? [
            {
              id: 'ctr-1',
              contractNo: 'TN-2026-001',
              contractType: 'STANDARD_ELECTRONIC',
              rentType: 'TENANT_RECEIVABLE',
              contractNature: 'NEW_SIGN',
              signStatus: 'SIGNED',
              contractStatus: 'ACTIVE',
              counterpartyName: '张三',
              counterpartyPhoneMasked: '138****0000',
              contractStart: '2026-01-01',
              contractEnd: '2026-12-31',
              rentPrice: '3000.00',
              depositMoney: '3000.00',
            },
          ]
        : [],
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
      tabCounts: {},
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

function resetState() {
  state.filled = true;
  state.roomInfoMissing = false;
  state.canWriteHousing = true;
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
  const table = container.querySelector<HTMLTableElement>(`[data-qft-earlier-table="${tableKey}"]`);
  return Array.from(table?.querySelectorAll('th') ?? []).map((th) => (th.textContent ?? '').trim());
}

function cellTexts(tableKey: string) {
  const table = container.querySelector<HTMLTableElement>(`[data-qft-earlier-table="${tableKey}"]`);
  return Array.from(table?.querySelectorAll('tbody td') ?? []).map((td) => (td.textContent ?? '').trim());
}

function emptyText() {
  return container.querySelector('[data-qft-earlier-empty="true"]')?.textContent?.trim();
}

it.each([
  { tab: 'follow_ups', action: '添加跟进', existingRecord: '备注内容A' },
  { tab: 'memos', action: '添加备忘', existingRecord: '备忘内容A' },
] as const)('无房源写权限时仍可看 $tab 记录，且隐藏 $action', ({ tab, action, existingRecord }) => {
  state.canWriteHousing = false;
  renderModal(tab);
  expect(cellTexts(tab)).toContain(existingRecord);
  const buttons = [...container.querySelectorAll('button')];
  expect(buttons.some((button) => button.textContent?.trim() === action)).toBe(false);
});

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

describe('房间详情 · 跟进记录按 batch-B 校正展示', () => {
  it('列头精确为 9 列并含其他操作', () => {
    renderModal('follow_ups');
    expect(QFT_FOLLOW_UP_COLUMNS).toEqual([
      '跟进时间',
      '跟进人',
      '跟进对象',
      '跟进事项',
      '备注内容',
      '跟进结果',
      '录音',
      '图片',
      '其他操作',
    ]);
    expect(columnLabels('follow_ups')).toEqual([...QFT_FOLLOW_UP_COLUMNS]);
  });

  it('行数据按列头顺序展示，其他操作保持只读占位', () => {
    renderModal('follow_ups');
    const cells = cellTexts('follow_ups');
    expect(cells[1]).toBe('李四');
    expect(cells[2]).toBe('房间');
    expect(cells[4]).toBe('备注内容A');
    expect(cells[5]).toBe('已联系');
    expect(cells[6]).toBe('有');
    expect(cells[7]).toBe('无');
    expect(cells[8]).toBe('—');
    expect(container.textContent).toContain('添加跟进');
  });

  it('空态为 batch-B 原文暂无数据，不再是旧文案', () => {
    state.filled = false;
    renderModal('follow_ups');
    expect(emptyText()).toBe(QFT_EARLIER_RECORDS_EMPTY_TEXT);
    expect(emptyText()).toBe('暂无数据');
    expect(container.textContent).not.toContain('暂无跟进记录');
  });
});

describe('房间详情 · 定金记录按 batch-B 校正展示', () => {
  it('列头精确为 13 列，不再使用账单编号/账单日旧列', () => {
    renderModal('deposits');
    expect(QFT_DEPOSIT_COLUMNS).toEqual([
      '交定时间',
      '客户姓名',
      '定金金额',
      '定金有效期',
      '租赁期限',
      '业务员',
      '定金审核',
      '状态',
      '备注',
      '是否抵扣',
      '定金收条',
      '其他操作',
      '定金退款',
    ]);
    expect(columnLabels('deposits')).toEqual([...QFT_DEPOSIT_COLUMNS]);
    expect(columnLabels('deposits')).not.toContain('账单编号');
    expect(columnLabels('deposits')).not.toContain('账单日');
  });

  it('行数据展示交定时间、客户姓名、定金金额与有效期，添加定金入口保留', () => {
    renderModal('deposits');
    const cells = cellTexts('deposits');
    expect(cells[0]).toBe('2026-02-01');
    expect(cells[1]).toBe('意向客王某');
    expect(cells[2]).toBe('¥1000.00');
    expect(cells[3]).toBe('2026-03-01');
    expect(container.textContent).toContain('添加定金');
  });

  it('空态为 batch-B 原文暂无数据', () => {
    state.filled = false;
    renderModal('deposits');
    expect(emptyText()).toBe('暂无数据');
    expect(container.textContent).not.toContain('该房间暂无定金收付记录');
  });
});

describe('房间详情 · 备忘提醒按 batch-B 校正展示', () => {
  it('列头精确为 6 列并含其他操作', () => {
    renderModal('memos');
    expect(QFT_MEMO_COLUMNS).toEqual([
      '登记时间',
      '备忘对象',
      '备忘内容',
      '登记人',
      '状态',
      '其他操作',
    ]);
    expect(columnLabels('memos')).toEqual([...QFT_MEMO_COLUMNS]);
  });

  it('行数据按列展示，其他操作保持只读占位', () => {
    renderModal('memos');
    const cells = cellTexts('memos');
    expect(cells[1]).toBe('租客');
    expect(cells[2]).toBe('备忘内容A');
    expect(cells[3]).toBe('王五');
    expect(cells[4]).toBe('待处理');
    expect(cells[5]).toBe('—');
    expect(container.textContent).toContain('添加备忘');
  });

  it('空态为 batch-B 原文暂无数据', () => {
    state.filled = false;
    renderModal('memos');
    expect(emptyText()).toBe('暂无数据');
    expect(container.textContent).not.toContain('暂无备忘提醒');
  });
});

describe('房间详情 · 电子合同按 batch-B 校正展示', () => {
  it('列头精确为 9 列并含其他操作', () => {
    renderModal('contracts');
    expect(QFT_CONTRACT_COLUMNS).toEqual([
      '合同种类',
      '合同类型',
      '对象',
      '客户姓名',
      '生成日期',
      '操作人',
      '签名',
      '发送状态',
      '其他操作',
    ]);
    expect(columnLabels('contracts')).toEqual([...QFT_CONTRACT_COLUMNS]);
    expect(columnLabels('contracts')).not.toContain('合同编号');
    expect(columnLabels('contracts')).not.toContain('月租/押金');
  });

  it('行数据展示合同类型、对象、客户姓名与签名，说明原文逐字展示', () => {
    renderModal('contracts');
    const cells = cellTexts('contracts');
    expect(cells[1]).toBe('电子合同');
    expect(cells[2]).toBe('租客');
    expect(cells[3]).toContain('张三');
    expect(cells[6]).toBe('SIGNED');
    const tip = (container.querySelector('[data-qft-contract-tip]')?.textContent ?? '').replace(/\s+/g, ' ').trim();
    expect(tip).toBe(QFT_CONTRACT_TIP);
    expect(tip).toBe(
      '功能说明： 本界面只显示当前租客的第一次签约的电子合同、续租电子合同以及电子交割单。前租客的电子合同需要在“退/换房记录”中查看。',
    );
  });

  it('创建交割单为待采集禁用，点击不发请求', () => {
    renderModal('contracts');
    const button = container.querySelector<HTMLButtonElement>('[data-qft-earlier-action="创建交割单"]');
    expect(button?.textContent?.trim()).toBe('创建交割单');
    expect(button?.disabled).toBe(true);
    expect(button?.getAttribute('title')).toBe('待采集');
    act(() => button?.click());
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('空态为 batch-B 原文暂无数据', () => {
    state.filled = false;
    renderModal('contracts');
    expect(emptyText()).toBe('暂无数据');
    expect(container.textContent).not.toContain('该房间暂无电子合同记录');
  });
});

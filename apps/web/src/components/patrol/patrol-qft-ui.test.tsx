// @vitest-environment jsdom

import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AUTH_CODES } from '@mengine/contracts';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PatrolPlanTab } from './patrol-plan-tab';
import { PatrolTaskTab } from './patrol-task-tab';
import {
  PATROL_DEFAULT_CHECK_ITEMS,
  PATROL_ITEM_CATEGORIES,
  PATROL_PLAN_COLUMNS,
  PATROL_TASK_COLUMNS,
  type PatrolOverviewData,
} from './patrol-types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());
const apiDownloadFile = vi.hoisted(() => vi.fn());
const hasPermissionMock = vi.hoisted(() => vi.fn<(code: string) => boolean>(() => true));

vi.mock('@/lib/api', () => ({
  apiRequest,
  apiDownloadFile,
}));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    profile: { companyId: 'company-a', isSuperManager: true },
    hasPermission: (code: string) => hasPermissionMock(code),
  }),
}));

function emptyOverview(): PatrolOverviewData {
  return {
    summary: {
      activeRulesCount: 0,
      totalTasks: 0,
      pendingCount: 0,
      issueFoundCount: 0,
      completedCount: 0,
      convertedRepairCount: 0,
      waitForTotal: 0,
      doneTotal: 0,
      cancelTotal: 0,
    },
    rules: [],
    tasks: [],
    candidateRooms: [],
    planRooms: [
      {
        id: 'room-1',
        housingId: 'housing-1',
        storeId: 'store-1',
        storeName: '示例门店A',
        businessType: 'CENTRALIZED',
        houseCode: 'H-1',
        doorNumber: '1-1',
        floorNumber: 1,
        roomNumber: '101',
        isFrozen: false,
        communityName: '示例小区A',
        label: '示例小区A 1-1 · 101',
      },
    ],
    candidateButlers: [{ id: 'member-1', displayName: '张三', storeId: 'store-1', storeName: '示例门店A' }],
    butlerRoomCounts: null,
    stores: [{ id: 'store-1', storeName: '示例门店A' }],
  };
}

function includesText(node: ParentNode | null | undefined, text: string): boolean {
  return (node?.textContent ?? '').indexOf(text) >= 0;
}

function setControlValue(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

async function settle() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function Harness({ tab }: { tab: 'tasks' | 'plans' }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return (
    <QueryClientProvider client={client}>
      {tab === 'tasks' ? <PatrolTaskTab /> : <PatrolPlanTab />}
    </QueryClientProvider>
  );
}

describe('巡房管理页对齐全房通', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    hasPermissionMock.mockReset();
    hasPermissionMock.mockImplementation(() => true);
    apiRequest.mockReset();
    apiDownloadFile.mockReset();
    apiRequest.mockImplementation(async (path: string) => {
      if (String(path).includes('butlerCountId=')) {
        return { data: { ...emptyOverview(), butlerRoomCounts: { CENTRALIZED: 2, JOINT: 1, WHOLE: 3, total: 6 } } };
      }
      return { data: emptyOverview() };
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('任务页展示原文 tab 内容、四个药丸、十二列和五个工具', async () => {
    await act(async () => {
      root.render(<Harness tab="tasks" />);
    });
    await settle();
    const headers = Array.from(host.querySelectorAll('th')).map((cell) => cell.textContent?.trim());
    expect(headers).toEqual([...PATROL_TASK_COLUMNS]);
    expect(host.querySelector('[data-testid="patrol-pill-all"]')?.textContent?.trim()).toBe('全部 0');
    expect(host.querySelector('[data-testid="patrol-pill-pending"]')?.textContent?.trim()).toBe('待巡房 0');
    expect(host.querySelector('[data-testid="patrol-pill-done"]')?.textContent?.trim()).toBe('已巡房 0');
    expect(host.querySelector('[data-testid="patrol-pill-cancelled"]')?.textContent?.trim()).toBe('已取消 0');
    expect(includesText(host, '暂无数据')).toBe(true);
    for (const label of ['默认视图', '批量', '创建计划', '巡房事项', '导出']) {
      const found = Array.from(host.querySelectorAll('button')).some((button) => button.textContent?.trim() === label);
      expect(found, label).toBe(true);
    }
    // 全房通工具栏只有这五个入口。旧页的手动新建任务、删除任务、新建旧规则不放进工具栏，接口保留。
    const toolbarLabels = Array.from(host.querySelectorAll('[data-testid^="patrol-tool-"], [data-testid="patrol-create-plan"]')).map(
      (element) => element.textContent?.trim(),
    );
    expect(toolbarLabels).toEqual(['默认视图', '批量', '创建计划', '巡房事项', '导出']);
    expect(includesText(host, '更多筛选')).toBe(true);
    expect(includesText(host, '重置')).toBe(true);
    const resultOptions = Array.from(
      host.querySelectorAll('[data-testid="patrol-result-status"] option'),
    ).map((option) => option.textContent?.trim());
    expect(resultOptions).toEqual(['巡房结果', '未开始', '正常', '异常']);
  });

  it('创建计划按房源字段带必填星号，按管家没有巡房人，提醒标未接入', async () => {
    await act(async () => {
      root.render(<Harness tab="tasks" />);
    });
    await settle();
    const open = Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.trim() === '创建计划');
    await act(async () => {
      open?.click();
    });
    const dialog = host.querySelector('[data-testid="patrol-create-plan-dialog"]');
    expect(includesText(dialog, '按房源创建计划')).toBe(true);
    expect(includesText(dialog, '按管家创建计划')).toBe(true);
    for (const label of ['*业务类型', '*巡房类型', '*包含冻结房源', '*事项配置', '*计划巡房日期', '*计划巡房时间', '*巡房人']) {
      expect(includesText(dialog, label), label).toBe(true);
    }
    expect(includesText(dialog, '集中')).toBe(true);
    expect(includesText(dialog, '整租')).toBe(true);
    expect(includesText(dialog, '合租')).toBe(true);
    expect(includesText(dialog, '自定义选择房源')).toBe(true);
    expect(includesText(dialog, '巡空置房源')).toBe(true);
    expect(includesText(dialog, '巡装修中房源')).toBe(true);
    expect(includesText(dialog, '巡已租房源')).toBe(true);
    expect(includesText(dialog, '请选择店面')).toBe(true);
    expect(includesText(dialog, '自定义巡房人')).toBe(true);
    expect(includesText(dialog, '读取【房源管家】作为巡房人')).toBe(true);
    expect(includesText(dialog, '日常巡房')).toBe(true);
    expect(includesText(dialog, '过滤节假日')).toBe(true);
    expect(includesText(dialog, '待复核')).toBe(false);
    expect(includesText(dialog, '未接入')).toBe(true);
    expect(includesText(dialog, '选择提醒人（待采集）')).toBe(true);
    expect(includesText(dialog, '取消')).toBe(true);
    expect(includesText(dialog, '确认')).toBe(true);
    const componentCandidates = [
      resolve(process.cwd(), 'apps/web/src/components/patrol/patrol-create-plan-modal.tsx'),
      resolve(process.cwd(), 'src/components/patrol/patrol-create-plan-modal.tsx'),
    ];
    const componentPath = componentCandidates.find((candidate) => existsSync(candidate));
    const source = readFileSync(componentPath as string, 'utf8');
    expect(source.includes('过遮节假日')).toBe(false);
    const butlerTab = Array.from(dialog?.querySelectorAll('button') ?? []).find((button) => button.textContent?.trim() === '按管家创建计划');
    await act(async () => {
      butlerTab?.click();
    });
    await settle();
    const butlerDialog = host.querySelector('[data-testid="patrol-create-plan-dialog"]');
    expect(includesText(butlerDialog, '*巡房管家')).toBe(true);
    expect(includesText(butlerDialog, '全部房源')).toBe(true);
    expect(includesText(butlerDialog, '巡房人')).toBe(false);
    expect(includesText(butlerDialog, '未接入')).toBe(true);
    const butler = butlerDialog?.querySelector('[data-testid="patrol-butler"]') as HTMLSelectElement | null;
    await act(async () => {
      if (butler) {
        butler.value = 'member-1';
        butler.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    await settle();
    expect(includesText(host.querySelector('[data-testid="patrol-create-plan-dialog"]'), '集中 2 套、合租 1 套、整租 3 套')).toBe(true);
  });

  it('巡房事项弹窗按采集原文展示默认名称、三开关、10 条检查内容与分类', async () => {
    await act(async () => {
      root.render(<Harness tab="tasks" />);
    });
    await settle();
    const items = Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.trim() === '巡房事项');
    await act(async () => {
      items?.click();
    });
    const dialog = host.querySelector('[data-testid="patrol-items-dialog"]');
    expect(includesText(dialog, '巡房事项')).toBe(true);
    expect(dialog?.querySelector('h2')?.textContent?.trim()).toBe('巡房事项');
    expect((dialog?.querySelector('[data-testid="patrol-items-name"]') as HTMLInputElement | null)?.value).toBe('日常巡房');
    for (const label of ['巡检照片必填', '需上传视频', '巡检情况必填', '添加巡房事项', '检查内容', '分类', '操作', '展开', '取消', '确认']) {
      expect(includesText(dialog, label), label).toBe(true);
    }
    const headers = Array.from(dialog?.querySelectorAll('th') ?? []).map((cell) => cell.textContent?.trim());
    expect(headers).toEqual(['检查内容', '分类', '操作']);
    const rows = Array.from(dialog?.querySelectorAll('[data-testid="patrol-items-row"]') ?? []);
    expect(rows.length).toBe(PATROL_DEFAULT_CHECK_ITEMS.length);
    const contents = rows.map((row) => (row.querySelector('input') as HTMLInputElement | null)?.value);
    const categories = rows.map((row) => (row.querySelector('select') as HTMLSelectElement | null)?.value);
    expect(contents).toEqual(PATROL_DEFAULT_CHECK_ITEMS.map((item) => item.itemName));
    expect(categories).toEqual(PATROL_DEFAULT_CHECK_ITEMS.map((item) => item.category));
    expect(contents).toEqual([
      '墙壁是否有渗水现象',
      '地板是否起翘破损',
      '家具是否正常',
      '房间是否所有灯都亮',
      '空调是否正常',
      '浴霸是否正常',
      '淋浴设备是否正常',
      '厨房龙头是否摇晃',
      '冰箱是否制冷',
      '卫生间和厨房下水是否堵塞',
    ]);
    expect(categories).toEqual([
      '维修类',
      '维修类',
      '维修类',
      '维修类',
      '维修类',
      '维修类',
      '维修类',
      '维修类',
      '维修类',
      '保洁类',
    ]);
    const firstCategoryOptions = Array.from((rows[0].querySelector('select') as HTMLSelectElement).options).map((option) => option.textContent?.trim());
    expect(firstCategoryOptions).toEqual([...PATROL_ITEM_CATEGORIES]);
    expect((rows[0].querySelector('input') as HTMLInputElement).maxLength).toBe(20);
    expect((rows[0].querySelector('input') as HTMLInputElement).placeholder).toBe('请输入内容');
  });

  it('计划页按采集原文展示列名、工具栏、筛选与空态，不保留待采集列头', async () => {
    await act(async () => {
      root.render(<Harness tab="plans" />);
    });
    await settle();
    const headers = Array.from(host.querySelectorAll('thead th')).map((cell) => cell.textContent?.trim());
    expect(headers).toEqual([...PATROL_PLAN_COLUMNS]);
    expect(headers[0]).toBe('计划类型');
    expect(headers[1]).toBe('巡房类型');
    expect(headers[2]).toBe('房源数量');
    expect(headers[5]).toBe('计划巡房人');
    expect(headers[6]).toBe('任务逾期提醒');
    expect(headers[7]).toBe('结果异常提醒');
    expect(includesText(host, '暂无数据')).toBe(true);
    expect(includesText(host, '暂无巡房计划')).toBe(false);
    expect(includesText(host, '巡房计划的筛选待采集')).toBe(false);
    for (const label of ['默认视图', '创建计划', '巡房事项', '删除计划', '搜索', '更多筛选', '重置']) {
      const found = Array.from(host.querySelectorAll('button')).some((button) => button.textContent?.trim() === label);
      expect(found, label).toBe(true);
    }
    const patrolTypeOptions = Array.from(host.querySelectorAll('select[aria-label="巡房类型"] option')).map((option) => option.textContent?.trim());
    expect(patrolTypeOptions).toEqual(['巡房类型', '自定义选择房源', '巡空置房源', '巡已租房源', '巡装修中房源', '管家全部房源']);
    const planTypeOptions = Array.from(host.querySelectorAll('select[aria-label="计划类型"] option')).map((option) => option.textContent?.trim());
    expect(planTypeOptions).toEqual(['计划类型', '房源计划', '管家计划']);
    const businessTypeOptions = Array.from(host.querySelectorAll('select[aria-label="业务类型"] option')).map((option) => option.textContent?.trim());
    expect(businessTypeOptions).toEqual(['业务类型', '整租', '合租', '集中']);
    expect((host.querySelector('input[aria-label="搜索"]') as HTMLInputElement | null)?.placeholder).toBe('搜索创建人/巡房');
  });

  it('计划页更多筛选抽屉展示采集字段与按钮，删除计划不发送请求', async () => {
    await act(async () => {
      root.render(<Harness tab="plans" />);
    });
    await settle();
    const more = Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.trim() === '更多筛选');
    await act(async () => {
      more?.click();
    });
    const drawer = host.querySelector('[data-testid="patrol-plan-more-filters"]');
    for (const label of ['筛选', '巡房类型', '计划类型', '业务类型', '计划创建时间', '至', '全选条件冻结到列表', '清空', '取消', '搜索']) {
      expect(includesText(drawer, label), label).toBe(true);
    }
    const createdStart = drawer?.querySelector('input[aria-label="计划创建时间起"]') as HTMLInputElement | null;
    const createdEnd = drawer?.querySelector('input[aria-label="计划创建时间止"]') as HTMLInputElement | null;
    expect(createdStart?.type).toBe('date');
    expect(createdEnd?.type).toBe('date');
    apiRequest.mockClear();
    const remove = host.querySelector('[data-testid="patrol-plan-delete"]') as HTMLButtonElement | null;
    await act(async () => {
      remove?.click();
    });
    expect(apiRequest.mock.calls.length).toBe(0);
    expect(includesText(host, '删除计划批量操作待采集，未执行删除')).toBe(true);
  });

  it('没有计划操作权限时不显示创建计划和删除计划，巡房事项仍可查看', async () => {
    hasPermissionMock.mockImplementation((code: string) => code !== 'lease:patrol:operate');
    await act(async () => {
      root.render(<Harness tab="plans" />);
    });
    await settle();
    expect(host.querySelector('[data-testid="patrol-plan-create"]')).toBe(null);
    expect(host.querySelector('[data-testid="patrol-plan-delete"]')).toBe(null);
    expect(host.querySelector('[data-testid="patrol-plan-items"]')).not.toBe(null);
  });

  it('计划页按采集列显示计划类型、巡房类型、日期与提醒，旧规则未知项显示 -', async () => {
    apiRequest.mockImplementation(async (path: string) => {
      if (String(path).includes('butlerCountId=')) {
        return { data: { ...emptyOverview(), butlerRoomCounts: { CENTRALIZED: 2, JOINT: 1, WHOLE: 3, total: 6 } } };
      }
      return {
        data: {
          ...emptyOverview(),
          rules: [
            {
              id: 'rule-new',
              ruleName: '按房源巡房 2026-12-01至2026-12-03',
              businessType: 'CENTRALIZED',
              storeId: 'store-1',
              storeName: '示例门店A',
              cycleType: 'MONTHLY',
              ruleMode: 'CUSTOM',
              checklistItems: [{ itemName: '日常巡房', required: true }],
              assigneeName: '张三',
              isActive: true,
              planMode: 'BY_HOUSING',
              planStartDate: '2026-12-01',
              planEndDate: '2026-12-03',
            },
            {
              id: 'rule-legacy',
              ruleName: '测试-勿用 旧规则',
              businessType: 'ALL',
              storeId: null,
              storeName: null,
              cycleType: 'MONTHLY',
              ruleMode: 'CUSTOM',
              checklistItems: [],
              assigneeName: '张三',
              isActive: true,
              planMode: null,
              planStartDate: null,
              planEndDate: null,
            },
          ],
        },
      };
    });
    await act(async () => {
      root.render(<Harness tab="plans" />);
    });
    await settle();
    const rows = Array.from(host.querySelectorAll('tbody tr'));
    expect(rows).toHaveLength(2);
    const newCells = Array.from(rows[0].querySelectorAll('td')).map((cell) => cell.textContent?.trim());
    expect(newCells[0]).toBe('房源计划');
    expect(newCells[1]).toBe('自定义选择房源');
    expect(newCells[2]).toBe('0');
    expect(newCells[3]).toBe('2026-12-01 至 2026-12-03');
    expect(newCells[4]).toBe('日常巡房');
    expect(newCells[5]).toBe('张三');
    expect(newCells[6]).toBe('-');
    expect(newCells[7]).toBe('-');
    expect(newCells[8]).toBe('待采集');
    expect(newCells[9]).toBe('-');
    const legacyCells = Array.from(rows[1].querySelectorAll('td')).map((cell) => cell.textContent?.trim());
    expect(legacyCells[0]).toBe('-');
    expect(legacyCells[1]).toBe('自定义选择房源');
    expect(legacyCells[2]).toBe('0');
    expect(legacyCells[3]).toBe('-');
    expect(legacyCells[4]).toBe('-');
    expect(legacyCells[5]).toBe('张三');
  });

  it('候选房源超过上限时提示缩小范围，不静默截断', async () => {
    apiRequest.mockImplementation(async (path: string) => {
      if (String(path).includes('butlerCountId=')) {
        return { data: { ...emptyOverview(), butlerRoomCounts: { CENTRALIZED: 2, JOINT: 1, WHOLE: 3, total: 6 } } };
      }
      return { data: { ...emptyOverview(), planRoomsTruncated: true } };
    });
    await act(async () => {
      root.render(<Harness tab="tasks" />);
    });
    await settle();
    const open = Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.trim() === '创建计划');
    await act(async () => {
      open?.click();
    });
    const notice = host.querySelector('[data-testid="patrol-plan-rooms-truncated"]');
    expect(includesText(notice, '超过 500 套')).toBe(true);
    expect(includesText(notice, '按管家创建计划')).toBe(true);
  });

  it('创建计划的请求不带测试-勿用前缀', async () => {
    await act(async () => {
      root.render(<Harness tab="tasks" />);
    });
    await settle();
    const open = Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.trim() === '创建计划');
    await act(async () => {
      open?.click();
    });
    const dialog = host.querySelector('[data-testid="patrol-create-plan-dialog"]');
    const planName = dialog?.querySelector('[data-testid="patrol-plan-name"]') as HTMLInputElement | null;
    expect(planName?.value).toBe('');
    const room = dialog?.querySelector('[data-testid="patrol-room-option"]') as HTMLInputElement | null;
    const start = dialog?.querySelector('[data-testid="patrol-date-start"]') as HTMLInputElement | null;
    const end = dialog?.querySelector('[data-testid="patrol-date-end"]') as HTMLInputElement | null;
    const inspector = dialog?.querySelector('[data-testid="patrol-inspector"]') as HTMLSelectElement | null;
    await act(async () => {
      room?.click();
      if (start) setControlValue(start, '2026-12-01');
      if (end) setControlValue(end, '2026-12-03');
      if (inspector) setControlValue(inspector, 'member-1');
    });
    const confirm = dialog?.querySelector('[data-testid="patrol-plan-confirm"]') as HTMLButtonElement | null;
    await act(async () => {
      confirm?.click();
    });
    await settle();
    const planCall = apiRequest.mock.calls.find((call) => String(call[0]).includes('/api/v1/patrol/plans'));
    const body = planCall?.[1]?.body as { ruleName?: string } | undefined;
    expect(planCall?.[1]?.method).toBe('POST');
    expect(body?.ruleName).toBe(undefined);
    expect(JSON.stringify(body).indexOf('测试-勿用')).toBe(-1);
  });

  it('计划名称留空用服务端默认名，填了就按填的提交', async () => {
    await act(async () => {
      root.render(<Harness tab="tasks" />);
    });
    await settle();
    const open = Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.trim() === '创建计划');
    await act(async () => {
      open?.click();
    });
    const dialog = host.querySelector('[data-testid="patrol-create-plan-dialog"]');
    const planName = dialog?.querySelector('[data-testid="patrol-plan-name"]') as HTMLInputElement | null;
    const room = dialog?.querySelector('[data-testid="patrol-room-option"]') as HTMLInputElement | null;
    const start = dialog?.querySelector('[data-testid="patrol-date-start"]') as HTMLInputElement | null;
    const end = dialog?.querySelector('[data-testid="patrol-date-end"]') as HTMLInputElement | null;
    const inspector = dialog?.querySelector('[data-testid="patrol-inspector"]') as HTMLSelectElement | null;
    await act(async () => {
      room?.click();
      if (planName) setControlValue(planName, '月度安全巡房');
      if (start) setControlValue(start, '2026-12-01');
      if (end) setControlValue(end, '2026-12-03');
      if (inspector) setControlValue(inspector, 'member-1');
    });
    const confirm = dialog?.querySelector('[data-testid="patrol-plan-confirm"]') as HTMLButtonElement | null;
    await act(async () => {
      confirm?.click();
    });
    await settle();
    const planCall = apiRequest.mock.calls.find((call) => String(call[0]).includes('/api/v1/patrol/plans'));
    const body = planCall?.[1]?.body as { ruleName?: string } | undefined;
    expect(body?.ruleName).toBe('月度安全巡房');
  });

  it('选发现隐患时完成请求带 ISSUE_FOUND 和隐患汇总', async () => {
    apiRequest.mockImplementation(async (path: string) => {
      if (String(path).includes('/complete')) {
        return { data: { id: 'task-1' } };
      }
      return {
        data: {
          ...emptyOverview(),
          summary: { ...emptyOverview().summary, totalTasks: 1, pendingCount: 1 },
          tasks: [
            {
              id: 'task-1',
              taskNo: 'XF-001',
              ruleId: null,
              roomId: 'room-1',
              roomAddress: '示例小区A 1-1 · 101',
              houseCode: 'H-1',
              propertyAddress: '示例小区A',
              doorNumber: '1-1',
              planName: '按房源巡房',
              storeName: '示例门店A',
              inspectorName: '张三',
              scheduledDate: '2026-12-01',
              completedAt: null,
              status: 'PENDING',
              resultStatus: 'NOT_STARTED',
              score: 100,
              issueSummary: null,
              convertedWorkOrderId: null,
              repairStatus: '-',
              cleaningStatus: '-',
              remark: null,
            },
          ],
        },
      };
    });
    await act(async () => {
      root.render(<Harness tab="tasks" />);
    });
    await settle();
    const complete = host.querySelector('[data-testid="patrol-complete"]') as HTMLButtonElement | null;
    await act(async () => {
      complete?.click();
    });
    const result = host.querySelector('[aria-label="巡检结果"]') as HTMLSelectElement | null;
    const summary = host.querySelector('[aria-label="隐患汇总"]') as HTMLTextAreaElement | null;
    const remark = host.querySelector('[aria-label="备注"]') as HTMLInputElement | null;
    await act(async () => {
      if (result) setControlValue(result, 'ISSUE_FOUND');
      if (summary) setControlValue(summary, '门锁松动');
      if (remark) setControlValue(remark, '现场已拍照');
    });
    const submit = host.querySelector('[data-testid="patrol-complete-confirm"]') as HTMLButtonElement | null;
    await act(async () => {
      submit?.click();
    });
    await settle();
    const completeCall = apiRequest.mock.calls.find((call) => String(call[0]).includes('/complete'));
    const body = completeCall?.[1]?.body as {
      status?: string;
      score?: number;
      issueSummary?: string;
      remark?: string;
      checkResults?: Array<{ itemName: string; passed: boolean; note?: string }>;
    };
    expect(completeCall?.[1]?.method).toBe('POST');
    expect(body?.status).toBe('ISSUE_FOUND');
    expect(body?.issueSummary).toBe('门锁松动');
    expect(body?.remark).toBe('现场已拍照');
    expect(body?.score).toBe(96);
    expect(body?.checkResults).toEqual([{ itemName: '综合巡检评估', passed: false, note: '门锁松动' }]);
  });

  const convertRepairFixtureTasks = () => {
    const baseTask = {
      taskNo: 'XF-002',
      ruleId: null,
      roomId: 'room-1',
      roomAddress: '示例小区A 1-1 · 101',
      houseCode: 'H-1',
      propertyAddress: '示例小区A',
      doorNumber: '1-1',
      planName: '按房源巡房',
      storeName: '示例门店A',
      inspectorName: '张三',
      scheduledDate: '2026-12-01',
      completedAt: null,
      resultStatus: 'NOT_STARTED',
      score: 100,
      issueSummary: null,
      convertedWorkOrderId: null,
      repairStatus: '-',
      cleaningStatus: '-',
      remark: null,
    };
    return [
      { ...baseTask, id: 'task-pending', status: 'PENDING' as const, doorNumber: '勿用P01' },
      { ...baseTask, id: 'task-issue', taskNo: 'XF-003', status: 'ISSUE_FOUND' as const, doorNumber: '勿用P03' },
      {
        ...baseTask,
        id: 'task-converted',
        taskNo: 'XF-004',
        status: 'ISSUE_FOUND' as const,
        convertedWorkOrderId: 'wo-1',
        doorNumber: '勿用P04',
      },
      { ...baseTask, id: 'task-done', taskNo: 'XF-005', status: 'COMPLETED' as const, doorNumber: '勿用P05' },
    ];
  };

  it('转报修只对发现隐患且未转单的任务显示，无维修管理权限时不显示', async () => {
    apiRequest.mockImplementation(async () => ({
      data: {
        ...emptyOverview(),
        summary: { ...emptyOverview().summary, totalTasks: 4, pendingCount: 1, doneTotal: 2 },
        tasks: convertRepairFixtureTasks(),
      },
    }));
    await act(async () => {
      root.render(<Harness tab="tasks" />);
    });
    await settle();
    const convertButtons = Array.from(host.querySelectorAll('[data-testid="patrol-convert-repair"]'));
    expect(convertButtons).toHaveLength(1);
    const rows = Array.from(host.querySelectorAll('tbody tr'));
    const rowOf = (door: string) => rows.find((row) => (row.textContent ?? '').indexOf(door) >= 0);
    expect(rowOf('勿用P03')?.querySelector('[data-testid="patrol-convert-repair"]')).not.toBe(null);
    expect(rowOf('勿用P01')?.querySelector('[data-testid="patrol-convert-repair"]')).toBe(null);
    expect(rowOf('勿用P04')?.querySelector('[data-testid="patrol-convert-repair"]')).toBe(null);
    expect(rowOf('勿用P05')?.querySelector('[data-testid="patrol-convert-repair"]')).toBe(null);

    hasPermissionMock.mockImplementation((code: string) => code !== AUTH_CODES.WORKORDER_REPAIR_MANAGE);
    await act(async () => {
      root.render(<Harness tab="tasks" />);
    });
    await settle();
    expect(host.querySelectorAll('[data-testid="patrol-convert-repair"]')).toHaveLength(0);
  });
});

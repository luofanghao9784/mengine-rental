// @vitest-environment jsdom

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WORK_ORDER_BASE_SETTING_TEXTS,
  WORK_ORDER_SETTINGS_TABS,
  WORK_ORDER_SMS_ACTIONS,
  WORK_ORDER_SMS_TEMPLATES,
  WORK_ORDER_SMS_TRIGGER_MODE,
  WorkOrderSettings,
} from './work-order-settings';

const apiRequest = vi.hoisted(() => vi.fn(async () => ({ data: {} })));
const invalidateQueries = vi.hoisted(() => vi.fn(async () => undefined));
const queryState = vi.hoisted(() => ({
  data: [] as unknown,
  isLoading: false,
  error: null as Error | null,
}));

vi.mock('@/lib/api', () => ({ apiRequest }));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ profile: { companyId: 'company-a', displayName: '测试-勿用 管理员' } }),
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: queryState.data, isLoading: queryState.isLoading, error: queryState.error }),
  useQueryClient: () => ({ invalidateQueries }),
}));

const stores = [
  { id: 'store-a', storeName: '测试-勿用 门店A' },
  { id: 'store-b', storeName: '测试-勿用 门店B' },
];

function renderSettings() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(createElement(WorkOrderSettings, { stores, onBack: () => undefined }));
  });
  return { host, root };
}

function buttonByText(host: HTMLElement, text: string): HTMLButtonElement {
  const button = [...host.querySelectorAll('button')].find((item) => item.textContent?.trim() === text);
  if (!button) throw new Error(`button ${text} not found`);
  return button as HTMLButtonElement;
}

function mondayKey(): string {
  const now = new Date();
  const day = now.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diff);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${monday.getFullYear()}-${pad(monday.getMonth() + 1)}-${pad(monday.getDate())}`;
}

function scheduleCell(host: HTMLElement, rowIndex: number, dayIndex: number): string {
  const row = host.querySelectorAll('[data-testid="work-order-schedule-settings"] tbody tr')[rowIndex];
  const cells = [...(row?.querySelectorAll('td') ?? [])];
  return (cells[dayIndex + 1]?.textContent ?? '').trim();
}

describe('维修保洁设置页', () => {
  let root: Root | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    queryState.data = [];
    queryState.isLoading = false;
    queryState.error = null;
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    document.body.innerHTML = '';
  });

  it('面包屑为维修保洁 · 设置，tab 依次为维修保洁排班、短信设置、基础设置', () => {
    const view = renderSettings();
    root = view.root;
    expect(WORK_ORDER_SETTINGS_TABS.map((tab) => tab.label)).toEqual([
      '维修保洁排班',
      '短信设置',
      '基础设置',
    ]);
    const breadcrumb = (view.host.querySelector('[data-testid="work-order-settings-breadcrumb"]')?.textContent ?? '')
      .replace(/\s+/g, '')
      .trim();
    expect(breadcrumb).toContain('维修保洁·设置');
    const tabs = [...view.host.querySelectorAll('[data-settings-tab]')].map((el) => el.textContent?.trim());
    expect(tabs).toEqual(['维修保洁排班', '短信设置', '基础设置']);
  });

  it('排班默认维修排班，周视图列为店面、周一至周日，无班次写暂未设置；班次设置只标待采集', () => {
    const view = renderSettings();
    root = view.root;
    const repairRadio = view.host.querySelector('input[name="work-order-schedule-kind"][value="REPAIR"]') as HTMLInputElement;
    const cleaningRadio = view.host.querySelector(
      'input[name="work-order-schedule-kind"][value="CLEANING"]',
    ) as HTMLInputElement;
    expect(repairRadio.checked).toBe(true);
    expect(cleaningRadio.checked).toBe(false);
    const headers = [...view.host.querySelectorAll('[data-testid="work-order-schedule-settings"] thead th')].map((th) =>
      (th.textContent ?? '').trim(),
    );
    expect(headers).toEqual(['店面', '周一', '周二', '周三', '周四', '周五', '周六', '周日']);
    const storeTrigger = view.host.querySelector('button[aria-label="排班店面"]') as HTMLButtonElement;
    expect(storeTrigger?.getAttribute('role')).toBe('combobox');
    act(() => {
      storeTrigger.click();
    });
    expect([...document.querySelectorAll('[role="listbox"] [role="option"]')].map((item) => item.textContent?.trim())).toEqual([
      '全部店面',
      '测试-勿用 门店A',
      '测试-勿用 门店B',
    ]);
    act(() => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(view.host.textContent).toContain('测试-勿用 门店A');
    expect(view.host.textContent).toContain('暂未设置');
    act(() => {
      buttonByText(view.host, '班次设置').click();
    });
    expect(view.host.textContent).toContain('班次设置待采集');
    expect(view.host.querySelector('dialog')).toBeNull();
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('排班周历显示全公司通用班次，且有效班次优先于停用班次', () => {
    const monday = mondayKey();
    queryState.data = {
      items: [
        {
          id: 'plan-global',
          storeId: null,
          shiftDate: monday,
          shiftType: 'MORNING',
          startTime: '08:00',
          endTime: '10:00',
          workOrderKinds: ['REPAIR'],
          isActive: true,
        },
        {
          id: 'plan-store-inactive',
          storeId: 'store-a',
          shiftDate: monday,
          shiftType: 'NIGHT',
          startTime: '20:00',
          endTime: '22:00',
          workOrderKinds: ['REPAIR'],
          isActive: false,
        },
        {
          id: 'plan-store-active',
          storeId: 'store-a',
          shiftDate: monday,
          shiftType: 'AFTERNOON',
          startTime: '12:00',
          endTime: '18:00',
          workOrderKinds: ['REPAIR'],
          isActive: true,
        },
        {
          id: 'plan-store-b-inactive',
          storeId: 'store-b',
          shiftDate: monday,
          shiftType: 'NIGHT',
          startTime: '20:00',
          endTime: '22:00',
          workOrderKinds: ['REPAIR'],
          isActive: false,
        },
      ],
    };
    const view = renderSettings();
    root = view.root;
    expect(scheduleCell(view.host, 0, 0)).toBe('午班 12:00-18:00');
    expect(scheduleCell(view.host, 1, 0)).toBe('早班 08:00-10:00');
  });

  it('短信设置逐字铺 8 个模板、触发模式、状态开关与预览/修改/还原/模拟发送', () => {
    const view = renderSettings();
    root = view.root;
    act(() => {
      buttonByText(view.host, '短信设置').click();
    });
    const names = [...view.host.querySelectorAll('[data-testid="work-order-sms-settings"] tbody tr td:first-child')].map(
      (td) => td.textContent?.trim(),
    );
    expect(names).toEqual([
      '空置维修',
      '租客报修',
      '维修人员',
      '空房保洁',
      '定时保洁',
      '收费保洁',
      '公区维修',
      '自定义保洁',
    ]);
    expect(names).toEqual(WORK_ORDER_SMS_TEMPLATES.map((template) => template.name));
    expect(view.host.textContent).toContain(WORK_ORDER_SMS_TEMPLATES[0].content);
    expect(view.host.textContent).toContain(WORK_ORDER_SMS_TRIGGER_MODE);
    expect(view.host.textContent).toContain('设置后手动发送');
    expect(view.host.textContent).toContain('应用场景');
    expect(view.host.querySelector('[data-testid="work-order-sms-pagination"]')?.textContent).toContain(
      '第 1 页/共 8 条',
    );
    const rows = [...view.host.querySelectorAll('[data-testid="work-order-sms-settings"] tbody tr')];
    for (const row of rows) {
      const actions = [...row.querySelectorAll('button')].map((button) => button.textContent?.trim());
      expect(actions).toEqual([...WORK_ORDER_SMS_ACTIONS]);
    }
    const status = view.host.querySelector('input[aria-label="空置维修状态"]') as HTMLInputElement;
    expect(status.checked).toBe(true);
    act(() => {
      status.click();
    });
    expect(status.checked).toBe(false);
    expect(view.host.textContent).toContain('关闭');
  });

  it('预览只显示正文；模拟发送只提示未接入，不发网络短信', () => {
    const view = renderSettings();
    root = view.root;
    act(() => {
      buttonByText(view.host, '短信设置').click();
    });
    act(() => {
      buttonByText(view.host, '预览').click();
    });
    const preview = view.host.querySelector('[data-testid="work-order-sms-preview"]');
    expect(preview?.textContent).toContain(WORK_ORDER_SMS_TEMPLATES[0].content);
    act(() => {
      buttonByText(view.host, '模拟发送').click();
    });
    expect(view.host.textContent).toContain('模拟发送未接入，未发出任何短信');
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('修改只改本地模板，还原回默认正文', () => {
    const view = renderSettings();
    root = view.root;
    act(() => {
      buttonByText(view.host, '短信设置').click();
    });
    act(() => {
      buttonByText(view.host, '修改').click();
    });
    const textarea = view.host.querySelector('textarea[aria-label="模板内容"]') as HTMLTextAreaElement;
    expect(textarea.value).toBe(WORK_ORDER_SMS_TEMPLATES[0].content);
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      setter?.call(textarea, '本地修改正文');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => {
      buttonByText(view.host, '保存').click();
    });
    expect(view.host.textContent).toContain('本地修改正文');
    act(() => {
      buttonByText(view.host, '还原').click();
    });
    expect(view.host.textContent).toContain(WORK_ORDER_SMS_TEMPLATES[0].content);
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('基础设置展示审核开关与原文说明，默认关闭；保存只写已有审核规则', async () => {
    const view = renderSettings();
    root = view.root;
    act(() => {
      buttonByText(view.host, '基础设置').click();
    });
    expect(view.host.textContent).toContain(WORK_ORDER_BASE_SETTING_TEXTS.section);
    expect(view.host.textContent).toContain(WORK_ORDER_BASE_SETTING_TEXTS.item);
    expect(view.host.textContent).toContain(WORK_ORDER_BASE_SETTING_TEXTS.switch);
    expect(view.host.textContent).toContain(WORK_ORDER_BASE_SETTING_TEXTS.effect);
    expect(view.host.textContent).toContain(WORK_ORDER_BASE_SETTING_TEXTS.scope);
    const toggle = view.host.querySelector(
      `input[aria-label="${WORK_ORDER_BASE_SETTING_TEXTS.switch}"]`,
    ) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    act(() => {
      toggle.click();
    });
    expect(toggle.checked).toBe(true);
    await act(async () => {
      buttonByText(view.host, '保存').click();
      await Promise.resolve();
    });
    expect(apiRequest).toHaveBeenCalledTimes(1);
    const [url, init] = (apiRequest as unknown as { mock: { calls: Array<[string, { method: string; body: Record<string, unknown> }]> } }).mock
      .calls[0];
    expect(url).toBe('/api/v1/rules/COMPANY/company-a');
    expect(init.method).toBe('PUT');
    expect(init.body.ruleDomain).toBe('AUDIT_GATE');
    expect(init.body.ruleKey).toBe('contract_gates');
    expect(init.body.rulePayload).toEqual({ repairPreAudit: true });
    expect(init.body.mergeRulePayload).toBe(true);
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['work-order-audit-rule'] });
  });

  it('基础设置读取失败或未就绪时明确提示并禁止保存', () => {
    queryState.isLoading = true;
    const loading = renderSettings();
    act(() => {
      buttonByText(loading.host, '基础设置').click();
    });
    const loadingSave = buttonByText(loading.host, '保存');
    expect(loading.host.textContent).toContain('规则读取中（未就绪），暂不可保存');
    expect(loadingSave.disabled).toBe(true);
    act(() => {
      loading.root.unmount();
    });
    document.body.innerHTML = '';

    queryState.isLoading = false;
    queryState.error = new Error('403 Forbidden');
    const failed = renderSettings();
    root = failed.root;
    act(() => {
      buttonByText(failed.host, '基础设置').click();
    });
    const failedSave = buttonByText(failed.host, '保存');
    expect(failed.host.textContent).toContain('无权读取或读取失败，暂不可保存');
    expect(failedSave.disabled).toBe(true);
    act(() => {
      failedSave.click();
    });
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('基础设置只提交 repairPreAudit 并让服务端合并，不把旧快照其它键写回', async () => {
    queryState.data = [
      {
        ruleKey: 'contract_gates',
        effectiveValue: { tenantCheckout: true, repairCreditPost: true, repairPreAudit: true },
      },
    ];
    const view = renderSettings();
    root = view.root;
    act(() => {
      buttonByText(view.host, '基础设置').click();
    });
    expect(view.host.querySelector('[data-testid="work-order-audit-rule-state"]')?.textContent).toBe(
      '当前规则：开启',
    );
    const toggle = view.host.querySelector(
      `input[aria-label="${WORK_ORDER_BASE_SETTING_TEXTS.switch}"]`,
    ) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    act(() => {
      toggle.click();
    });
    await act(async () => {
      buttonByText(view.host, '保存').click();
      await Promise.resolve();
    });
    expect(apiRequest).toHaveBeenCalledTimes(1);
    const [, init] = (apiRequest as unknown as {
      mock: { calls: Array<[string, { method: string; body: Record<string, unknown> }]> };
    }).mock.calls[0];
    expect(init.body.rulePayload).toEqual({ repairPreAudit: false });
    expect(init.body.mergeRulePayload).toBe(true);
    expect(JSON.stringify(init.body)).not.toContain('tenantCheckout');
    expect(JSON.stringify(init.body)).not.toContain('repairCreditPost');
  });
});

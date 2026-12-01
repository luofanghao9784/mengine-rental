// @vitest-environment jsdom

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement, StrictMode, type ComponentType, type PropsWithChildren } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CLEANING_FORM_TYPE_OPTIONS,
  REPAIR_ITEM_GROUPS,
  VACANT_REPAIR_QUICK_SLOTS,
  VACANT_REPAIR_TIME_SLOTS,
  VacantRepairDialog,
  CleaningRegisterDialog,
} from './work-order-create-forms';
import { QftDetailModal } from '@/components/qft-detail-modal';

const apiRequest = vi.hoisted(() => vi.fn(async () => ({ data: { orderNo: 'GD-WX-000001' } })));
const queryState = vi.hoisted(() => ({
  data: [{ id: 'member-a', displayName: '测试-勿用 员工A' }] as unknown,
  isLoading: false,
  error: null as Error | null,
  lastOptions: null as null | { queryKey?: unknown[]; queryFn?: () => Promise<unknown> },
}));

vi.mock('@/lib/api', () => ({ apiRequest }));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ profile: { displayName: '测试-勿用 管理员' } }),
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: { queryKey?: unknown[]; queryFn?: () => Promise<unknown> }) => {
    queryState.lastOptions = options;
    return { data: queryState.data, isLoading: queryState.isLoading, error: queryState.error };
  },
  useQueryClient: () => ({ invalidateQueries: vi.fn(async () => undefined) }),
}));

function render(node: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(node);
  });
  return { host, root };
}

function fieldOrder(host: HTMLElement): Array<string | null> {
  return [...host.querySelectorAll('[data-wo-field]')].map((el) => el.getAttribute('data-wo-field'));
}

function combo(host: HTMLElement, label: string): HTMLButtonElement {
  const trigger = host.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement;
  if (!trigger) throw new Error(`combobox ${label} not found`);
  return trigger;
}

function openCombo(host: HTMLElement, label: string) {
  act(() => {
    combo(host, label).click();
  });
  return [...document.querySelectorAll('[role="listbox"] [role="option"]')].map((item) =>
    item.textContent?.trim(),
  );
}

function chooseCombo(host: HTMLElement, label: string, option: string) {
  act(() => {
    combo(host, label).click();
  });
  const target = [...document.querySelectorAll('[role="listbox"] [role="option"]')].find(
    (item) => item.textContent?.trim() === option,
  ) as HTMLButtonElement | undefined;
  if (!target) throw new Error(`option ${option} not found in ${label}`);
  act(() => {
    target.click();
  });
}

function setInputValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(element, value);
  act(() => {
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function buttonByText(host: HTMLElement, text: string): HTMLButtonElement {
  const button = [...host.querySelectorAll('button')].find((item) => item.textContent?.trim() === text);
  if (!button) throw new Error(`button ${text} not found`);
  return button as HTMLButtonElement;
}

function resetQueryState() {
  queryState.data = [{ id: 'member-a', displayName: '测试-勿用 员工A' }];
  queryState.isLoading = false;
  queryState.error = null;
  queryState.lastOptions = null;
}

describe('空置维修表单', () => {
  let root: Root | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    resetQueryState();
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    document.body.innerHTML = '';
  });

  it('标题、字段顺序、必填与只读项按补采原文', () => {
    const view = render(
      createElement(VacantRepairDialog, {
        roomId: 'room-a',
        storeId: 'store-a',
        roomLabel: '示例小区A 1幢102',
        onClose: () => undefined,
      }),
    );
    root = view.root;
    expect(view.host.textContent).toContain('空置维修');
    expect(fieldOrder(view.host)).toEqual([
      '报修时间',
      '登记人',
      '期望时间',
      '维修人',
      '报修物品',
      '责任归属',
      '工单管家',
      '报修事件',
      '维修图片',
    ]);
    const required = [...view.host.querySelectorAll('[data-wo-field][data-required="true"]')].map((el) =>
      el.getAttribute('data-wo-field'),
    );
    expect(required).toEqual(['期望时间', '维修人', '责任归属', '报修事件']);
    const readonly = [...view.host.querySelectorAll('input[readonly]')].map((el) => el.getAttribute('aria-label'));
    expect(readonly).toEqual(['报修时间', '登记人']);
    expect(view.host.textContent).not.toContain('紧急程度');
    expect(view.host.textContent).not.toContain('费用承担方');
    expect(view.host.textContent).not.toContain('进展');
    expect(view.host.textContent).toContain(
      '功能说明：在此发布维修信息，您指定的维修工会收到短信息，即使维修工在外面作业也能及时知道接下来的工作任务。',
    );
  });

  it('时间段选日期前禁用，选日期后有 8 项；快捷按钮为白天都可以/上午都可以/下午都可以', () => {
    const view = render(
      createElement(VacantRepairDialog, {
        roomId: 'room-a',
        storeId: 'store-a',
        onClose: () => undefined,
      }),
    );
    root = view.root;
    const slot = combo(view.host, '时间段');
    expect(slot.disabled).toBe(true);
    const date = view.host.querySelector('input[aria-label="期望日期"]') as HTMLInputElement;
    setInputValue(date, '2026-12-01');
    expect(combo(view.host, '时间段').disabled).toBe(false);
    expect(openCombo(view.host, '时间段')).toEqual(['请选择', ...VACANT_REPAIR_TIME_SLOTS]);
    act(() => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    const quick = VACANT_REPAIR_QUICK_SLOTS.map((text) => buttonByText(view.host, text));
    expect(quick).toHaveLength(3);
    act(() => {
      quick[1].click();
    });
    expect(combo(view.host, '时间段').textContent).toContain('上午都可以');
    const quickOnly = [...view.host.querySelectorAll('button.mw-btn-outline')]
      .map((button) => button.textContent?.trim())
      .filter((text) => (VACANT_REPAIR_QUICK_SLOTS as readonly string[]).includes(text ?? ''));
    expect(quickOnly).toEqual(['白天都可以', '上午都可以', '下午都可以']);
  });

  it('报修物品两级级联非必填，责任归属初始未选', () => {
    const view = render(
      createElement(VacantRepairDialog, {
        roomId: 'room-a',
        storeId: 'store-a',
        onClose: () => undefined,
      }),
    );
    root = view.root;
    expect(openCombo(view.host, '报修物品分类')).toEqual(['请选择', ...REPAIR_ITEM_GROUPS.map((group) => group.label)]);
    act(() => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    chooseCombo(view.host, '报修物品分类', '电器类');
    expect(openCombo(view.host, '报修物品')).toEqual(['请选择', ...REPAIR_ITEM_GROUPS[0].items]);
    act(() => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    const radios = [...view.host.querySelectorAll('input[type="radio"][name="vacant-repair-responsibility"]')] as HTMLInputElement[];
    expect(radios.map((radio) => radio.value)).toEqual(['TENANT', 'COMPANY', 'LANDLORD']);
    expect(radios.some((radio) => radio.checked)).toBe(false);
  });

  it('关闭不提交，不发任何请求', () => {
    const onClose = vi.fn();
    const view = render(
      createElement(VacantRepairDialog, {
        roomId: 'room-a',
        storeId: 'store-a',
        onClose,
      }),
    );
    root = view.root;
    act(() => {
      buttonByText(view.host, '关闭').click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('确认后走已有工单创建接口，带报修物品/时间段/维修人，不发短信', async () => {
    const onClose = vi.fn();
    const view = render(
      createElement(VacantRepairDialog, {
        roomId: 'room-a',
        storeId: 'store-a',
        onClose,
      }),
    );
    root = view.root;
    setInputValue(view.host.querySelector('input[aria-label="期望日期"]') as HTMLInputElement, '2026-12-01');
    act(() => {
      buttonByText(view.host, '上午都可以').click();
    });
    chooseCombo(view.host, '维修人', '测试-勿用 员工A');
    act(() => {
      (view.host.querySelector('input[type="radio"][name="vacant-repair-responsibility"][value="COMPANY"]') as HTMLInputElement).click();
    });
    chooseCombo(view.host, '报修物品分类', '电器类');
    chooseCombo(view.host, '报修物品', '冰箱');
    setInputValue(view.host.querySelector('textarea[aria-label="报修事件"]') as HTMLTextAreaElement, '冰箱不制冷');
    await act(async () => {
      buttonByText(view.host, '确认').click();
      await Promise.resolve();
    });
    expect(apiRequest).toHaveBeenCalledTimes(1);
    const [url, init] = (apiRequest as unknown as {
      mock: { calls: Array<[string, { method: string; body: Record<string, unknown> }]> };
    }).mock.calls[0];
    expect(url).toBe('/api/v1/work-orders');
    expect(init.method).toBe('POST');
    expect(init.body.kind).toBe('REPAIR');
    expect(init.body.categoryCode).toBe('空置维修');
    expect(init.body.repairItemLabel).toBe('电器类/冰箱');
    expect(init.body.timeSlot).toBe('上午都可以');
    expect(init.body.assigneeMemberId).toBe('member-a');
    expect(init.body.responsibility).toBe('COMPANY');
    expect(String(url)).not.toContain('sms');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('人员选项走工单专用接口并带门店，不走要求 system:org:manage 的 org/members', async () => {
    apiRequest.mockImplementationOnce(async () => ({
      data: [{ id: 'member-a', displayName: '测试-勿用 员工A' }],
    }) as unknown as { data: { orderNo: string } });
    render(
      createElement(VacantRepairDialog, {
        roomId: 'room-a',
        storeId: 'store-a',
        onClose: () => undefined,
      }),
    );
    expect(queryState.lastOptions?.queryKey).toEqual(['work-order-form-members', 'store-a']);
    const members = await queryState.lastOptions?.queryFn?.();
    expect(members).toEqual([{ id: 'member-a', displayName: '测试-勿用 员工A' }]);
    expect(apiRequest).toHaveBeenCalledTimes(1);
    const [url] = (apiRequest as unknown as { mock: { calls: Array<[string]> } }).mock.calls[0];
    expect(url).toBe('/api/v1/work-orders/form-members?storeId=store-a');
    expect(url).not.toContain('/api/v1/org/members');
  });

  it('人员加载失败与确实无人可选分开提示', () => {
    queryState.data = undefined;
    queryState.error = new Error('403 Forbidden');
    const failed = render(
      createElement(VacantRepairDialog, {
        roomId: 'room-a',
        storeId: 'store-a',
        onClose: () => undefined,
      }),
    );
    expect(failed.host.textContent).toContain('人员加载失败，请稍后重试');
    expect(failed.host.textContent).not.toContain('暂无可选人员');
    const select = failed.host.querySelector('button[aria-label="维修人"]') as HTMLButtonElement;
    expect(select.disabled).toBe(true);
    act(() => {
      failed.root.unmount();
    });
    queryState.data = [];
    queryState.error = null;
    const empty = render(
      createElement(VacantRepairDialog, {
        roomId: 'room-a',
        storeId: 'store-a',
        onClose: () => undefined,
      }),
    );
    expect(empty.host.textContent).toContain('暂无可选人员');
    expect(empty.host.textContent).not.toContain('人员加载失败');
    act(() => {
      empty.root.unmount();
    });
    document.body.innerHTML = '';
  });

  it('上传协议未采集时选择前禁用，不显示已选张数', () => {
    const view = render(
      createElement(VacantRepairDialog, {
        roomId: 'room-a',
        storeId: 'store-a',
        onClose: () => undefined,
      }),
    );
    root = view.root;
    const upload = buttonByText(view.host, '点击上传');
    expect(upload.disabled).toBe(true);
    expect(upload.getAttribute('title')).toBe('上传协议待采集');
    expect(view.host.querySelector('input[type="file"]')).toBeNull();
    expect(view.host.textContent).toContain('上传协议待采集，暂不可选择图片');
    expect(view.host.textContent).not.toContain('已选');
  });

  it('提交中禁用关闭，且第一次请求成功不关闭重开的第二次草稿', async () => {
    const onClose = vi.fn();
    let resolveFirst: ((value: { data: { orderNo: string } }) => void) | null = null;
    apiRequest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve as (value: { data: { orderNo: string } }) => void;
        }),
    );
    const first = render(
      createElement(VacantRepairDialog, {
        roomId: 'room-a',
        storeId: 'store-a',
        onClose,
      }),
    );
    setInputValue(first.host.querySelector('input[aria-label="期望日期"]') as HTMLInputElement, '2026-12-01');
    chooseCombo(first.host, '维修人', '测试-勿用 员工A');
    act(() => {
      (first.host.querySelector('input[type="radio"][name="vacant-repair-responsibility"][value="COMPANY"]') as HTMLInputElement).click();
    });
    setInputValue(first.host.querySelector('textarea[aria-label="报修事件"]') as HTMLTextAreaElement, '冰箱不制冷');
    await act(async () => {
      buttonByText(first.host, '确认').click();
      await Promise.resolve();
    });
    expect(buttonByText(first.host, '关闭').disabled).toBe(true);
    act(() => {
      buttonByText(first.host, '关闭').click();
    });
    expect(onClose).not.toHaveBeenCalled();
    act(() => {
      first.root.unmount();
    });
    const second = render(
      createElement(VacantRepairDialog, {
        roomId: 'room-a',
        storeId: 'store-a',
        onClose,
      }),
    );
    root = second.root;
    await act(async () => {
      resolveFirst?.({ data: { orderNo: 'GD-WX-OLD' } });
      await Promise.resolve();
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(second.host.querySelector('[data-testid="vacant-repair-dialog"]')).not.toBeNull();
  });
it('严格模式重复挂载后提交成功仍会关闭，按钮不卡在提交中', async () => {
    const onClose = vi.fn();
    const view = render(
      createElement(
        StrictMode,
        null,
        createElement(VacantRepairDialog, {
          roomId: 'room-a',
          storeId: 'store-a',
          onClose,
        }),
      ),
    );
    root = view.root;
    setInputValue(view.host.querySelector('input[aria-label="期望日期"]') as HTMLInputElement, '2026-12-01');
    chooseCombo(view.host, '维修人', '测试-勿用 员工A');
    act(() => {
      (view.host.querySelector('input[type="radio"][name="vacant-repair-responsibility"][value="COMPANY"]') as HTMLInputElement).click();
    });
    setInputValue(view.host.querySelector('textarea[aria-label="报修事件"]') as HTMLTextAreaElement, '冰箱不制冷');
    await act(async () => {
      buttonByText(view.host, '确认').click();
      await Promise.resolve();
    });
    expect(apiRequest).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(buttonByText(view.host, '确认').textContent).toBe('确认');
    expect(buttonByText(view.host, '关闭').disabled).toBe(false);
  });
});

describe('登记保洁表单', () => {
  let root: Root | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    resetQueryState();
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    document.body.innerHTML = '';
  });

  it('标题、字段顺序、必填与默认责任归属按补采原文', () => {
    const view = render(
      createElement(CleaningRegisterDialog, {
        roomId: 'room-a',
        storeId: 'store-a',
        onClose: () => undefined,
      }),
    );
    root = view.root;
    expect(view.host.textContent).toContain('登记保洁');
    expect(fieldOrder(view.host)).toEqual([
      '登记时间',
      '登记人',
      '期望时间',
      '保洁人员',
      '保洁类型',
      '责任归属',
      '工单管家',
      '保洁详情',
      '保洁图片',
    ]);
    const required = [...view.host.querySelectorAll('[data-wo-field][data-required="true"]')].map((el) =>
      el.getAttribute('data-wo-field'),
    );
    expect(required).toEqual(['期望时间', '保洁人员', '保洁类型', '责任归属', '保洁详情']);
    const tenant = view.host.querySelector(
      'input[type="radio"][name="cleaning-register-responsibility"][value="TENANT"]',
    ) as HTMLInputElement;
    expect(tenant.checked).toBe(true);
    expect(view.host.textContent).toContain(
      '在此发布保洁信息，您指定的保洁人员会收到短信息，即使保洁人员在外操作业也能及时知道接下来的工作任务。',
    );
  });

  it('期望时间无快捷按钮，选日期后时间段显示无数据；保洁类型三项、详情占位限制300以内', () => {
    const view = render(
      createElement(CleaningRegisterDialog, {
        roomId: 'room-a',
        storeId: 'store-a',
        onClose: () => undefined,
      }),
    );
    root = view.root;
    const slot = combo(view.host, '时间段');
    expect(slot.disabled).toBe(true);
    expect(view.host.textContent).not.toContain('白天都可以');
    expect(view.host.textContent).not.toContain('上午都可以');
    expect(view.host.textContent).not.toContain('下午都可以');
    const date = view.host.querySelector('input[aria-label="期望日期"]') as HTMLInputElement;
    setInputValue(date, '2026-12-01');
    expect(combo(view.host, '时间段').disabled).toBe(false);
    expect(openCombo(view.host, '时间段')).toEqual(['无数据']);
    act(() => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(openCombo(view.host, '保洁类型')).toEqual(['请选择', ...CLEANING_FORM_TYPE_OPTIONS]);
    act(() => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    const detail = view.host.querySelector('textarea[aria-label="保洁详情"]') as HTMLTextAreaElement;
    expect(detail.getAttribute('placeholder')).toBe('限制300以内');
  });

  it('关闭不提交，不发任何请求', () => {
    const onClose = vi.fn();
    const view = render(
      createElement(CleaningRegisterDialog, {
        roomId: 'room-a',
        storeId: 'store-a',
        onClose,
      }),
    );
    root = view.root;
    act(() => {
      buttonByText(view.host, '关闭').click();
    });
    expect(apiRequest).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('确认后按保洁工单提交且时间段为空', async () => {
    const onClose = vi.fn();
    const view = render(
      createElement(CleaningRegisterDialog, {
        roomId: 'room-a',
        storeId: 'store-a',
        onClose,
      }),
    );
    root = view.root;
    setInputValue(view.host.querySelector('input[aria-label="期望日期"]') as HTMLInputElement, '2026-12-01');
    chooseCombo(view.host, '保洁人员', '测试-勿用 员工A');
    chooseCombo(view.host, '保洁类型', '空房保洁');
    setInputValue(view.host.querySelector('textarea[aria-label="保洁详情"]') as HTMLTextAreaElement, '退房保洁');
    await act(async () => {
      buttonByText(view.host, '确认').click();
      await Promise.resolve();
    });
    expect(apiRequest).toHaveBeenCalledTimes(1);
    const [url, init] = (apiRequest as unknown as {
      mock: { calls: Array<[string, { method: string; body: Record<string, unknown> }]> };
    }).mock.calls[0];
    expect(url).toBe('/api/v1/work-orders');
    expect(init.method).toBe('POST');
    expect(init.body.kind).toBe('CLEANING');
    expect(init.body.categoryCode).toBe('空房保洁');
    expect(init.body.timeSlot).toBeNull();
    expect(init.body.responsibility).toBe('TENANT');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('保洁图片上传同样在协议未采集时禁用并明确提示', () => {
    const view = render(
      createElement(CleaningRegisterDialog, {
        roomId: 'room-a',
        storeId: 'store-a',
        onClose: () => undefined,
      }),
    );
    root = view.root;
    const upload = buttonByText(view.host, '点击上传');
    expect(upload.disabled).toBe(true);
    expect(upload.getAttribute('title')).toBe('上传协议待采集');
    expect(view.host.querySelector('input[type="file"]')).toBeNull();
    expect(view.host.textContent).toContain('上传协议待采集，暂不可选择图片');
    expect(view.host.textContent).not.toContain('已选');
  });

  it('保洁提交中禁用关闭，且过期请求成功不关闭重开草稿', async () => {
    const onClose = vi.fn();
    let resolveFirst: ((value: { data: { orderNo: string } }) => void) | null = null;
    apiRequest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve as (value: { data: { orderNo: string } }) => void;
        }),
    );
    const first = render(
      createElement(CleaningRegisterDialog, {
        roomId: 'room-a',
        storeId: 'store-a',
        onClose,
      }),
    );
    setInputValue(first.host.querySelector('input[aria-label="期望日期"]') as HTMLInputElement, '2026-12-01');
    chooseCombo(first.host, '保洁人员', '测试-勿用 员工A');
    chooseCombo(first.host, '保洁类型', '空房保洁');
    setInputValue(first.host.querySelector('textarea[aria-label="保洁详情"]') as HTMLTextAreaElement, '退房保洁');
    await act(async () => {
      buttonByText(first.host, '确认').click();
      await Promise.resolve();
    });
    expect(buttonByText(first.host, '关闭').disabled).toBe(true);
    act(() => {
      buttonByText(first.host, '关闭').click();
    });
    expect(onClose).not.toHaveBeenCalled();
    act(() => {
      first.root.unmount();
    });
    const second = render(
      createElement(CleaningRegisterDialog, {
        roomId: 'room-a',
        storeId: 'store-a',
        onClose,
      }),
    );
    root = second.root;
    await act(async () => {
      resolveFirst?.({ data: { orderNo: 'GD-BJ-OLD' } });
      await Promise.resolve();
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(second.host.querySelector('[data-testid="cleaning-register-dialog"]')).not.toBeNull();
  });

  it('严格模式重复挂载后保洁提交成功仍会关闭，按钮不卡在提交中', async () => {
    const onClose = vi.fn();
    const view = render(
      createElement(
        StrictMode,
        null,
        createElement(CleaningRegisterDialog, {
          roomId: 'room-a',
          storeId: 'store-a',
          onClose,
        }),
      ),
    );
    root = view.root;
    setInputValue(view.host.querySelector('input[aria-label="期望日期"]') as HTMLInputElement, '2026-12-01');
    chooseCombo(view.host, '保洁人员', '测试-勿用 员工A');
    chooseCombo(view.host, '保洁类型', '空房保洁');
    setInputValue(view.host.querySelector('textarea[aria-label="保洁详情"]') as HTMLTextAreaElement, '退房保洁');
    await act(async () => {
      buttonByText(view.host, '确认').click();
      await Promise.resolve();
    });
    expect(apiRequest).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(buttonByText(view.host, '确认').textContent).toBe('确认');
    expect(buttonByText(view.host, '关闭').disabled).toBe(false);
  });

  it('房间详情内嵌登记弹窗时，Escape 不会关闭父详情跳过成功回调', () => {
    const onDetailClose = vi.fn();
    const DetailModal = QftDetailModal as unknown as ComponentType<
      PropsWithChildren<{ open: boolean; title: string; onClose: () => void }>
    >;
    const view = render(
      createElement(
        DetailModal,
        { open: true, title: '房间详情', onClose: onDetailClose },
        createElement(VacantRepairDialog, {
          roomId: 'room-a',
          storeId: 'store-a',
          onClose: () => undefined,
        }),
      ),
    );
    root = view.root;
    act(() => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onDetailClose).not.toHaveBeenCalled();
  });
});

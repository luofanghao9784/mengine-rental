// @vitest-environment jsdom

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';
import type { ReserveHousingRow } from './crm-types';
import { ReserveHousingTab } from './reserve-housing-tab';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());
const STORE_ID = '11111111-0002-4000-8000-000000000001';
const MEMBER_ID = '11111111-0004-4000-8000-000000000001';
const MEMBER_B_ID = '11111111-0004-4000-8000-000000000002';
const HOUSING_ID = '11111111-aaaa-4111-8111-111111111111';
const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
const CROSS_PAGE_ID = '11111111-dddd-4111-8111-111111111111';

interface HousingPageMock {
  items: ReserveHousingRow[];
  total: number;
}
interface FilterSummaryMock {
  items: Array<{ id: string; salesmanMemberId: string | null; plateType: string }>;
  total: number;
  plateTypeCounts: { PRIVATE: number; PUBLIC: number };
}
let housingPageMock: HousingPageMock;
let filterSummaryMock: FilterSummaryMock;

vi.mock('@/lib/api', () => ({
  apiRequest,
  apiDownloadFile: vi.fn(),
}));

vi.mock('@/lib/work-stores', () => ({
  useWorkStores: () => ({ data: [{ id: STORE_ID, storeName: '测试-勿用 门店A' }] }),
}));

vi.mock('next/link', () => ({
  default: ({
    children,
    href,
    ...rest
  }: {
    children: React.ReactNode;
    href: string;
    onClick?: () => void;
    className?: string;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: (opts: { queryKey?: unknown[]; enabled?: boolean; queryFn?: () => Promise<unknown> }) => {
    const key = opts.queryKey?.[0];
    if (key === 'reserve-housings') {
      return { data: housingPageMock };
    }
    if (key === 'reserve-housing-filter-summary') {
      return { data: filterSummaryMock };
    }
    if (key === 'crm-store-groups') {
      return { data: [] };
    }
    if (key === 'crm-communities') {
      return { data: [{ id: '11111111-0005-4000-8000-000000000001', communityName: '测试-勿用 小区' }] };
    }
    if (key === 'reserve-housing-area-options') {
      return { data: ['测试-勿用 区域当前页', '测试-勿用 区域第二页'] };
    }
    return { data: undefined };
  },
}));

const MASKED_ROW: ReserveHousingRow = {
  id: HOUSING_ID,
  storeId: STORE_ID,
  storeName: '测试-勿用 门店A',
  businessType: 'WHOLE',
  plateType: 'PRIVATE',
  auditStatus: 'PENDING',
  propertyAddress: '测试-勿用 物业地址A',
  ownerSurname: '张',
  ownerPhoneMasked: '138****0000',
  sourceChannelCode: 'walk_in',
  renovationState: '精装',
  expectedPrice: REDACTED_MONEY,
  salesmanMemberId: MEMBER_ID,
  doorNumber: '608室',
  layoutRooms: 2,
  layoutHalls: 1,
  layoutBaths: 1,
  layoutKitchens: 1,
  suitableTypes: ['WHOLE'],
  followUpAt: null,
};

const APPROVED_ROW: ReserveHousingRow = {
  ...MASKED_ROW,
  id: '11111111-bbbb-4111-8111-111111111111',
  auditStatus: 'APPROVED',
  propertyAddress: '测试-勿用 物业地址B',
};

/** 旧行：业务员为空，其他必填字段齐全，用于真实表单 checkValidity 覆盖「只改备注保持未分配」。 */
const LEGACY_UNASSIGNED_ROW: ReserveHousingRow = {
  ...MASKED_ROW,
  id: '11111111-cccc-4111-8111-111111111111',
  propertyAddress: '测试-勿用 旧行空业务员C',
  doorNumber: 'C-101',
  ownerSurname: '测试-勿用 王五',
  sourceChannelCode: 'walk_in',
  renovationState: '精装',
  expectedPrice: '1800.00',
  salesmanMemberId: null,
  detailInfo: null,
  trusteeshipInfo: null,
};

const MEMBERS = [
  { id: MEMBER_ID, displayName: '测试-勿用 张三' },
  { id: MEMBER_B_ID, displayName: '测试-勿用 李四' },
];

function buttonByText(scope: ParentNode, text: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.trim().includes(text));
  if (!found) throw new Error(`找不到按钮：${text}`);
  return found as HTMLButtonElement;
}

async function settle(times = 8) {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function renderTab() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <ReserveHousingTab
        tabButtons={<span>页签</span>}
        canBatchSalesman
        onOpenProtectSettings={vi.fn()}
        onOpenRankings={vi.fn()}
        onRefresh={async () => undefined}
        onNotice={vi.fn()}
        onError={vi.fn()}
        memberMap={new Map(MEMBERS.map((m) => [m.id, m.displayName]))}
        members={MEMBERS}
        profileCompanyId={COMPANY_ID}
        profileDisplayName="测试-勿用 张三"
        profileMemberId={MEMBER_ID}
        rankings={undefined}
      />,
    );
  });
  return { container, root };
}

describe('储备房源 tab 行为回归（jsdom）', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    apiRequest.mockReset();
    housingPageMock = {
      items: [MASKED_ROW, APPROVED_ROW, LEGACY_UNASSIGNED_ROW],
      total: 3,
    };
    filterSummaryMock = {
      items: [
        { id: HOUSING_ID, salesmanMemberId: MEMBER_ID, plateType: 'PRIVATE' },
        { id: APPROVED_ROW.id, salesmanMemberId: APPROVED_ROW.salesmanMemberId ?? null, plateType: 'PRIVATE' },
        {
          id: LEGACY_UNASSIGNED_ROW.id,
          salesmanMemberId: LEGACY_UNASSIGNED_ROW.salesmanMemberId ?? null,
          plateType: 'PRIVATE',
        },
      ],
      total: 3,
      plateTypeCounts: { PRIVATE: 3, PUBLIC: 0 },
    };
    apiRequest.mockImplementation(async (url: string, opts?: { method?: string; body?: Record<string, unknown> }) => {
      if (typeof url === 'string' && url.includes('/api/v1/crm/reserve-housings?')) {
        return { data: [MASKED_ROW, APPROVED_ROW] };
      }
      if (opts?.method === 'PATCH') {
        return { data: MASKED_ROW };
      }
      if (opts?.method === 'POST' && url.includes('batch-salesman')) {
        return { data: { updatedCount: 1 } };
      }
      if (opts?.method === 'POST' && url.includes('/convert')) {
        return { data: { houseCode: 'H-001' } };
      }
      return { data: [] };
    });
  });

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
  });

  it('B1：遮蔽底价编辑时表单可提交且 PATCH 不带 expectedPrice', async () => {
    ({ container, root } = renderTab());
    await settle();

    const moreButtons = Array.from(container!.querySelectorAll('button')).filter((b) => b.textContent?.trim() === '更多');
    expect(moreButtons.length).toBeGreaterThan(0);
    await act(async () => {
      moreButtons[0]!.click();
    });
    await settle(4);

    await act(async () => {
      buttonByText(document.body, '编辑资料').click();
    });
    await settle(4);

    const form = document.body.querySelector('form[aria-label="编辑储备房源"]') as HTMLFormElement | null;
    expect(form).toBeTruthy();
    const priceInput = form!.querySelector('input[aria-label="业主报价"]') as HTMLInputElement;
    expect(priceInput.disabled).toBe(true);
    expect(priceInput.required).toBe(false);
    expect(priceInput.placeholder).toBe('无权查看，保持原报价');
    expect(form!.checkValidity()).toBe(true);

    await act(async () => {
      buttonByText(form!, '保存修改').click();
    });
    await settle(6);

    const patchCall = apiRequest.mock.calls.find(
      ([url, opts]) => typeof url === 'string' && url.includes(HOUSING_ID) && opts?.method === 'PATCH',
    );
    expect(patchCall).toBeTruthy();
    const body = patchCall?.[1]?.body as Record<string, unknown> | undefined;
    expect(body).toBeTruthy();
    expect(Object.keys(body!)).toEqual(expect.not.arrayContaining(['expectedPrice']));
  });

  it('B2：批量修改业务员只打房源接口并在成功后清空勾选', async () => {
    ({ container, root } = renderTab());
    await settle();

    const checkboxes = Array.from(container!.querySelectorAll('tbody input[type="checkbox"]'));
    expect(checkboxes.length).toBeGreaterThan(0);
    await act(async () => {
      (checkboxes[0] as HTMLInputElement).click();
    });
    await settle(2);
    expect((checkboxes[0] as HTMLInputElement).checked).toBe(true);

    await act(async () => {
      buttonByText(container!, '批量修改业务员').click();
    });
    await settle(4);

    const batchForm = document.body.querySelector('form[aria-label="批量修改储备房源业务员"]') as HTMLFormElement;
    expect(batchForm).toBeTruthy();
    // 打开弹窗时会按「原业务员≠目标业务员」预填新业务员（MwSelect 自定义下拉，不测控件实现细节）。
    const newSalesmanTrigger = batchForm.querySelector('button[aria-label="目标新业务员"]');
    expect(newSalesmanTrigger?.textContent).toContain('测试-勿用 李四');

    await act(async () => {
      buttonByText(batchForm, '确认批量修改').click();
    });
    await settle(8);

    const batchCalls = apiRequest.mock.calls.filter(
      ([url]) => typeof url === 'string' && url.includes('/api/v1/crm/reserve-housings/batch-salesman'),
    );
    expect(batchCalls).toHaveLength(1);
    const body = batchCalls[0]?.[1]?.body as {
      targetType: string;
      ids: string[];
      newSalesmanMemberId: string;
    };
    expect(body.targetType).toBe('RESERVE_HOUSING');
    expect(body.ids).toContain(HOUSING_ID);
    expect(body.newSalesmanMemberId).toBe(MEMBER_B_ID);

    await settle(2);
    expect((checkboxes[0] as HTMLInputElement).checked).toBe(false);
  });

  it('B4：按原业务员批量移交覆盖全量筛选结果，不受当前页与页脚分项误统计影响', async () => {
    housingPageMock = { items: [MASKED_ROW, APPROVED_ROW], total: 4 };
    filterSummaryMock = {
      items: [
        { id: HOUSING_ID, salesmanMemberId: MEMBER_ID, plateType: 'PRIVATE' },
        { id: CROSS_PAGE_ID, salesmanMemberId: MEMBER_ID, plateType: 'PRIVATE' },
        { id: APPROVED_ROW.id, salesmanMemberId: MEMBER_B_ID, plateType: 'PUBLIC' },
        {
          id: '11111111-eeee-4111-8111-111111111111',
          salesmanMemberId: null,
          plateType: 'PUBLIC',
        },
      ],
      total: 4,
      plateTypeCounts: { PRIVATE: 2, PUBLIC: 2 },
    };
    ({ container, root } = renderTab());
    await settle();

    // 页脚私盘 / 公盘与全量总数并列，必须用全量筛选结果统计，而不是当前页 2 条。
    expect(container!.textContent).toContain('私盘 2');
    expect(container!.textContent).toContain('公盘 2');

    await act(async () => {
      buttonByText(container!, '批量修改业务员').click();
    });
    await settle(4);
    const batchForm = document.body.querySelector('form[aria-label="批量修改储备房源业务员"]') as HTMLFormElement;
    expect(batchForm).toBeTruthy();

    const pickOption = async (triggerLabel: string, value: string) => {
      const trigger = batchForm.querySelector(`button[aria-label="${triggerLabel}"]`) as HTMLButtonElement;
      await act(async () => {
        trigger.click();
      });
      await settle(1);
      const option = Array.from(document.querySelectorAll('[role="option"]')).find(
        (el) => el.getAttribute('data-value') === value,
      ) as HTMLButtonElement | undefined;
      expect(option).toBeTruthy();
      await act(async () => {
        option!.click();
      });
      await settle(1);
    };

    await pickOption('原业务员', MEMBER_ID);
    await pickOption('目标新业务员', MEMBER_B_ID);
    await act(async () => {
      buttonByText(batchForm, '确认批量修改').click();
    });
    await settle(8);

    const batchCall = apiRequest.mock.calls.find(
      ([url]) => typeof url === 'string' && url.includes('/api/v1/crm/reserve-housings/batch-salesman'),
    );
    expect(batchCall).toBeTruthy();
    const body = batchCall?.[1]?.body as { ids: string[]; oldSalesmanMemberId?: string; newSalesmanMemberId: string };
    expect(body.oldSalesmanMemberId).toBe(MEMBER_ID);
    // 当前页只有 HOUSING_ID，CROSS_PAGE_ID 在第二页；全量候选必须一起移交。
    expect(body.ids).toEqual(expect.arrayContaining([HOUSING_ID, CROSS_PAGE_ID]));
    expect(body.ids).toHaveLength(2);
    expect(body.ids).not.toContain(APPROVED_ROW.id);
    expect(body.newSalesmanMemberId).toBe(MEMBER_B_ID);
  });

  it('B3：转正式时遮蔽底价不预填金额并展示留空提示', async () => {
    ({ container, root } = renderTab());
    await settle();

    const convertButtons = Array.from(container!.querySelectorAll('button')).filter((b) =>
      b.textContent?.includes('转正式'),
    );
    expect(convertButtons.length).toBeGreaterThan(0);
    await act(async () => {
      convertButtons[0]!.click();
    });
    await settle(4);

    const pricing = document.body.querySelector('input[aria-label="转正挂牌月租"]') as HTMLInputElement;
    const floor = document.body.querySelector('input[aria-label="转正收房底价"]') as HTMLInputElement;
    expect(pricing.value).toBe('');
    expect(floor.value).toBe('');
    expect(floor.required).toBe(false);
    expect(document.body.querySelector('[data-testid="convert-price-redacted-hint"]')).toBeTruthy();

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(pricing, '2200');
      pricing.dispatchEvent(new Event('input', { bubbles: true }));
      pricing.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle(2);

    const convertForm = pricing.closest('form') as HTMLFormElement;
    await act(async () => {
      buttonByText(convertForm, '确认转正式房源').click();
    });
    await settle(8);

    const convertCall = apiRequest.mock.calls.find(
      ([url, opts]) => typeof url === 'string' && url.includes('/convert') && opts?.method === 'POST',
    );
    expect(convertCall).toBeTruthy();
    const body = convertCall?.[1]?.body as Record<string, unknown>;
    expect(body.ownerFloorPrice).toBeNull();
  });

  it('待采集入口只提示待采集，不发起写请求', async () => {
    ({ container, root } = renderTab());
    await settle();

    await act(async () => {
      buttonByText(container!, '添加').click();
    });
    await settle(2);
    expect(container!.textContent).toContain('跟进添加表单待采集，未发起写请求');

    await act(async () => {
      buttonByText(container!, '更多>>').click();
    });
    await settle(2);
    expect(container!.textContent).toContain('跟进信息更多内容待采集');

    await act(async () => {
      buttonByText(container!, '列表自定义').click();
    });
    await settle(2);
    const customizeDialog = document.body.querySelector('[role="dialog"][aria-label="列表自定义"]');
    expect(customizeDialog?.getAttribute('aria-label')).toBe('列表自定义');
    await act(async () => {
      buttonByText(customizeDialog!, '保存').click();
    });
    await settle(2);
    expect(container!.textContent).toContain('列表自定义已保存，仅对当前用户生效');

    await act(async () => {
      buttonByText(container!, '录入房源').click();
    });
    await settle(2);
    const addProperty = buttonByText(document.body, '添加物业');
    expect(addProperty.disabled).toBe(true);
    await act(async () => {
      addProperty.click();
    });
    await settle(2);

    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('列表自定义保存后检查实际列头：勾选盘源出现，取消装修情况消失', async () => {
    ({ container, root } = renderTab());
    await settle();

    const headerLabels = () =>
      Array.from(container!.querySelectorAll('table')[0]!.querySelectorAll('thead th')).map((th) =>
        th.textContent?.trim(),
      );
    expect(headerLabels()).toContain('装修情况');
    expect(headerLabels()).not.toContain('盘源');

    await act(async () => {
      buttonByText(container!, '列表自定义').click();
    });
    await settle(2);
    const dialog = document.body.querySelector('[role="dialog"][aria-label="列表自定义"]') as HTMLElement;
    const plate = dialog.querySelector('input[aria-label="列表自定义 盘源"]') as HTMLInputElement;
    const renovation = dialog.querySelector('input[aria-label="列表自定义 装修情况"]') as HTMLInputElement;
    await act(async () => {
      plate.click();
      renovation.click();
    });
    await settle(1);
    await act(async () => {
      buttonByText(dialog, '保存').click();
    });
    await settle(2);

    expect(headerLabels()).toContain('盘源');
    expect(headerLabels()).not.toContain('装修情况');
    expect(container!.textContent).toContain('列表自定义已保存，仅对当前用户生效');
  });

  it('操作日志搜索把日期条件带进请求，不再忽略弹窗参数', async () => {
    ({ container, root } = renderTab());
    await settle();

    await act(async () => {
      buttonByText(container!, '操作日志').click();
    });
    await settle(2);
    const dialog = document.body.querySelector('[role="dialog"][aria-label="操作日志"]') as HTMLElement;
    expect(dialog).toBeTruthy();

    const from = dialog.querySelector('input[aria-label="操作时间起"]') as HTMLInputElement;
    const to = dialog.querySelector('input[aria-label="操作时间止"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(from, '2026-11-01');
      from.dispatchEvent(new Event('input', { bubbles: true }));
      from.dispatchEvent(new Event('change', { bubbles: true }));
      setter?.call(to, '2026-11-30');
      to.dispatchEvent(new Event('input', { bubbles: true }));
      to.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle(1);

    await act(async () => {
      buttonByText(dialog, '搜索').click();
    });
    await settle(4);

    const logCalls = apiRequest.mock.calls.filter(
      ([url]) => typeof url === 'string' && url.includes('/reserve-housings/operation-logs'),
    );
    expect(logCalls.length).toBeGreaterThan(1);
    const lastUrl = logCalls[logCalls.length - 1]![0] as string;
    expect(lastUrl).toContain('operatedFrom=2026-11-01');
    expect(lastUrl).toContain('operatedTo=2026-11-30');
  });

  it('操作日志搜索未返回就关闭，过期成功回调不会重新打开弹窗', async () => {
    ({ container, root } = renderTab());
    await settle();

    let resolveLogs: ((value: unknown) => void) | undefined;
    apiRequest.mockImplementation(async (url: string) => {
      if (typeof url === 'string' && url.includes('/reserve-housings/operation-logs')) {
        return new Promise((resolve) => {
          resolveLogs = resolve;
        });
      }
      if (typeof url === 'string' && url.includes('/api/v1/crm/reserve-housings?')) {
        return { data: { items: [MASKED_ROW, APPROVED_ROW], total: 2 } };
      }
      return { data: [] };
    });

    await act(async () => {
      buttonByText(container!, '操作日志').click();
    });
    await settle(2);
    expect(document.body.querySelector('[role="dialog"][aria-label="操作日志"]')).toBeTruthy();

    await act(async () => {
      (document.body.querySelector('button[aria-label="关闭操作日志"]') as HTMLButtonElement).click();
    });
    await settle(2);
    expect(document.body.querySelector('[role="dialog"][aria-label="操作日志"]')).toBeNull();

    await act(async () => {
      resolveLogs?.({ data: [{ id: 'late', actionCode: 'CRM_RESERVE_HOUSING_X', entityType: 'ReserveHousing', entityId: HOUSING_ID, operatorName: '迟到', operatedAt: '2026-11-30T00:00:00.000Z', summary: null }] });
    });
    await settle(4);
    expect(document.body.querySelector('[role="dialog"][aria-label="操作日志"]')).toBeNull();
  });

  it('空业务员旧行用真实表单 checkValidity 即可通过，只改备注保存后仍未分配', async () => {
    ({ container, root } = renderTab());
    await settle();

    const row = Array.from(container!.querySelectorAll('tbody tr')).find((tr) =>
      tr.textContent?.includes('测试-勿用 旧行空业务员C'),
    );
    expect(row).toBeTruthy();
    const more = Array.from(row!.querySelectorAll('button')).find((b) => b.textContent?.trim() === '更多');
    await act(async () => {
      more!.click();
    });
    await settle(2);
    await act(async () => {
      buttonByText(document.body, '编辑资料').click();
    });
    await settle(4);

    const form = document.body.querySelector('form[aria-label="编辑储备房源"]') as HTMLFormElement | null;
    expect(form).toBeTruthy();
    const salesmanTrigger = form!.querySelector('button[aria-label="业务员"]') as HTMLButtonElement;
    expect(salesmanTrigger).toBeTruthy();
    // 业务员在编辑模式下不再是无条件 required：真实表单校验必须通过。
    expect(form!.checkValidity()).toBe(true);
    expect(salesmanTrigger.closest('label')?.textContent).not.toContain('*业务员');

    const remark = form!.querySelector('textarea[aria-label="备注"]') as HTMLTextAreaElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      setter?.call(remark, '测试-勿用 只改备注保持未分配');
      remark.dispatchEvent(new Event('input', { bubbles: true }));
      remark.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle(2);

    await act(async () => {
      buttonByText(form!, '保存修改').click();
    });
    await settle(6);

    const patchCall = apiRequest.mock.calls.find(
      ([url, opts]) =>
        typeof url === 'string' &&
        url.includes(LEGACY_UNASSIGNED_ROW.id) &&
        opts?.method === 'PATCH',
    );
    expect(patchCall).toBeTruthy();
    const body = patchCall?.[1]?.body as Record<string, unknown>;
    expect(body.remark).toBe('测试-勿用 只改备注保持未分配');
    // 未改业务员就不发送该键，库里的「未分配」不会被旧草稿写回。
    expect(Object.prototype.hasOwnProperty.call(body, 'salesmanMemberId')).toBe(false);
  });

  it('区域筛选项来自独立候选接口，不依赖当前页 items', async () => {
    ({ container, root } = renderTab());
    await settle();

    await act(async () => {
      buttonByText(container!, '展开').click();
    });
    await settle(2);
    const areaTrigger = container!.querySelector('button[aria-label="更多筛选区域"]') as HTMLButtonElement;
    expect(areaTrigger).toBeTruthy();
    await act(async () => {
      areaTrigger.click();
    });
    await settle(2);

    const options = Array.from(document.body.querySelectorAll('[role="option"]')).map((option) =>
      option.textContent?.trim(),
    );
    // 第二页才有的区域也必须出现在候选里，而不是只从当前页两条 items 提取。
    expect(options).toContain('测试-勿用 区域第二页');
    expect(options).toContain('测试-勿用 区域当前页');
  });
});

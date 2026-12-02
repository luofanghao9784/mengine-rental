// @vitest-environment jsdom

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';
import { ApiClientError } from '@/lib/api';
import type { ReserveHousingRow } from './crm-types';
import { ReserveHousingTab } from './reserve-housing-tab';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());
const observed = vi.hoisted(() => ({ queryKeys: [] as unknown[][] }));
const STORE_ID = '11111111-0002-4000-8000-000000000001';
const MEMBER_ID = '11111111-0004-4000-8000-000000000001';
const MEMBER_B_ID = '11111111-0004-4000-8000-000000000002';
const HOUSING_ID = '11111111-aaaa-4111-8111-111111111111';
const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
const CROSS_PAGE_ID = '11111111-dddd-4111-8111-111111111111';
const DEPARTED_MEMBER_ID = '11111111-0004-4000-8000-000000000099';
const DEPARTED_HOUSING_ID = '11111111-ffff-4111-8111-111111111111';

interface HousingPageMock {
  items: ReserveHousingRow[];
  total: number;
}
interface FilterSummaryMock {
  items: Array<{ id: string; salesmanMemberId: string | null; salesmanName?: string | null; plateType: string }>;
  total: number;
  plateTypeCounts: { PRIVATE: number; PUBLIC: number };
  auditStatusCounts: { PENDING: number; APPROVED: number };
}
interface CommunityMock {
  id: string;
  cityId?: string;
  cityName?: string;
  areaName?: string | null;
  communityName: string;
  address?: string;
}
let housingPageMock: HousingPageMock;
let filterSummaryMock: FilterSummaryMock;
let communitiesMock: CommunityMock[];

vi.mock('@/lib/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/api')>(),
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
    observed.queryKeys.push(opts.queryKey ?? []);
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
      return { data: communitiesMock };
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
  suitableTypes: null,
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

const SAME_NAME_SALESMEN = [
  { id: MEMBER_ID, displayName: '测试-勿用 同名员工', storeName: '测试-勿用 门店A' },
  { id: MEMBER_B_ID, displayName: '测试-勿用 同名员工', storeName: '测试-勿用 门店B' },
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

async function pickSelectOption(scope: ParentNode, triggerLabel: string, value: string) {
  const trigger = scope.querySelector(`button[aria-label="${triggerLabel}"]`) as HTMLButtonElement;
  expect(trigger).toBeTruthy();
  await act(async () => {
    trigger.click();
  });
  await settle(1);
  const option = Array.from(document.body.querySelectorAll('[role="option"]')).find(
    (el) => el.getAttribute('data-value') === value,
  ) as HTMLButtonElement | undefined;
  expect(option).toBeTruthy();
  await act(async () => {
    option!.click();
  });
  await settle(1);
}

function renderTab(overrides: Partial<React.ComponentProps<typeof ReserveHousingTab>> = {}) {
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
        {...overrides}
      />,
    );
  });
  return { container, root };
}

describe('储备房源 tab 行为回归（jsdom）', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    sessionStorage.clear();
    apiRequest.mockReset();
    observed.queryKeys = [];
    communitiesMock = [{ id: '11111111-0005-4000-8000-000000000001', communityName: '测试-勿用 小区' }];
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
      auditStatusCounts: { PENDING: 2, APPROVED: 1 },
    };
    apiRequest.mockImplementation(async (url: string, opts?: { method?: string; body?: Record<string, unknown> }) => {
      if (typeof url === 'string' && url.includes('/api/v1/crm/reserve-housings?')) {
        return { data: [MASKED_ROW, APPROVED_ROW] };
      }
      if (opts?.method === 'PATCH') {
        return { data: MASKED_ROW };
      }
      if (opts?.method === 'POST' && url.includes('batch-salesman')) {
        const body = opts?.body as { ids?: string[] } | undefined;
        return { data: { updatedCount: body?.ids?.length ?? 1, updatedIds: body?.ids ?? [] } };
      }
      if (opts?.method === 'POST' && url.includes('/convert')) {
        return { data: { houseCode: 'H-001' } };
      }
      return { data: [] };
    });
  });

  afterEach(() => {
    sessionStorage.clear();
    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
  });

  it('更多筛选用店面区分同名业务员，缺店名时只显示姓名，筛选仍发送成员 id', async () => {
    ({ container, root } = renderTab({
      members: [
        ...SAME_NAME_SALESMEN,
        { id: 'no-store', displayName: '测试-勿用 无店名员工' },
        { id: 'blank-store', displayName: '测试-勿用 空店名员工', storeName: ' ' },
      ],
    }));
    await act(async () => buttonByText(container!, '展开').click());
    const trigger = container!.querySelector<HTMLButtonElement>('button[aria-label="更多筛选业务员"]')!;
    await act(async () => trigger.click());
    const listbox = document.getElementById(trigger.getAttribute('aria-controls')!)!;
    const options = Array.from(listbox.querySelectorAll<HTMLButtonElement>('[role="option"]'));

    expect(options.map((option) => [option.dataset.value, option.textContent?.trim()])).toEqual([
      ['', '全部'],
      [MEMBER_ID, '测试-勿用 同名员工-测试-勿用 门店A'],
      [MEMBER_B_ID, '测试-勿用 同名员工-测试-勿用 门店B'],
      ['no-store', '测试-勿用 无店名员工'],
      ['blank-store', '测试-勿用 空店名员工'],
    ]);

    await act(async () => options.find((option) => option.dataset.value === MEMBER_B_ID)!.click());
    const listQuery = observed.queryKeys.findLast(([key]) => key === 'reserve-housings')?.[2] as string;
    expect(new URLSearchParams(listQuery).get('salesmanMemberId')).toBe(MEMBER_B_ID);
  });

  it('录入弹窗默认当前成员并按归属店面显示业务员，可以关闭而不保存', async () => {
    ({ container, root } = renderTab({ members: SAME_NAME_SALESMEN }));
    await act(async () => buttonByText(container!, '录入房源').click());
    const form = document.body.querySelector<HTMLFormElement>('form[aria-label="录入房源"]')!;
    const trigger = form.querySelector<HTMLButtonElement>('button[aria-label="业务员"]')!;
    expect(trigger.textContent?.trim()).toBe('测试-勿用 同名员工-测试-勿用 门店A');

    await pickSelectOption(form, '业务员', MEMBER_B_ID);
    expect(trigger.textContent?.trim()).toBe('测试-勿用 同名员工-测试-勿用 门店B');
    expect(trigger.closest('label')?.querySelector<HTMLInputElement>('input[required]')?.value).toBe(MEMBER_B_ID);

    await act(async () => form.querySelector<HTMLButtonElement>('button[aria-label="关闭录入房源"]')!.click());
    expect(document.body.querySelector('form[aria-label="录入房源"]')).toBeNull();
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('编辑弹窗按成员 id 回显同名业务员及其店面，保存仍提交成员 id', async () => {
    ({ container, root } = renderTab({ members: SAME_NAME_SALESMEN }));
    const row = container!.querySelector('tbody tr')!;
    await act(async () => buttonByText(row, '更多').click());
    await act(async () => buttonByText(document.body, '编辑资料').click());
    const form = document.body.querySelector<HTMLFormElement>('form[aria-label="编辑储备房源"]')!;
    const trigger = form.querySelector<HTMLButtonElement>('button[aria-label="业务员"]')!;
    expect(trigger.textContent?.trim()).toBe('测试-勿用 同名员工-测试-勿用 门店A');

    await pickSelectOption(form, '业务员', MEMBER_B_ID);
    expect(trigger.textContent?.trim()).toBe('测试-勿用 同名员工-测试-勿用 门店B');
    await act(async () => buttonByText(form, '保存修改').click());

    expect(apiRequest).toHaveBeenCalledWith(`/api/v1/crm/reserve-housings/${HOUSING_ID}`, {
      method: 'PATCH',
      body: expect.objectContaining({ salesmanMemberId: MEMBER_B_ID }),
    });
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
      auditStatusCounts: { PENDING: 3, APPROVED: 1 },
    };
    ({ container, root } = renderTab());
    await settle();

    // 页脚私盘 / 公盘与全量总数并列，必须用全量筛选结果统计，而不是当前页 2 条。
    expect(container!.textContent).toContain('私盘 2');
    expect(container!.textContent).toContain('公盘 2');
    // 待审批 / 已过审同样按全量摘要统计，不能随翻页从全量数缩成当前页数。
    expect(container!.textContent).toContain('待审批 3');
    expect(container!.textContent).toContain('已过审 1');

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
    const communitySelect = convertForm.querySelector<HTMLButtonElement>('[aria-label="转正所属物业"]')!;
    expect(communitySelect.textContent).toContain('请选择物业');
    expect(convertForm.querySelector<HTMLInputElement>('input[aria-hidden="true"][required]')?.value).toBe('');
    await act(async () => buttonByText(convertForm, '确认转正式房源').click());
    expect(apiRequest.mock.calls.some(([url]) => typeof url === 'string' && url.endsWith('/convert'))).toBe(false);
    await pickSelectOption(convertForm, '转正所属物业', communitiesMock[0]!.id);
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
    expect(body.communityId).toBe(communitiesMock[0]!.id);
  });

  it('已关联的储备房源转正时沿用关联物业，并显示同名物业的地址', async () => {
    communitiesMock = [
      { id: '11111111-0005-4000-8000-000000000001', communityName: '同名小区', address: '一号院' },
      { id: '11111111-0005-4000-8000-000000000002', communityName: '同名小区', address: '二号院' },
      { id: '11111111-0005-4000-8000-000000000003', communityName: '同名小区', address: '三号院' },
      { id: '11111111-0005-4000-8000-000000000004', communityName: '同名小区', address: '三号院' },
    ];
    housingPageMock = { items: [{ ...APPROVED_ROW, propertyCommunityId: communitiesMock[1]!.id }], total: 1 };
    ({ container, root } = renderTab());
    await act(async () => buttonByText(container!, '转正式').click());
    const select = document.body.querySelector<HTMLButtonElement>('[aria-label="转正所属物业"]')!;
    expect(select.textContent).toContain('同名小区（二号院）');
    await act(async () => select.click());
    const options = Array.from(document.body.querySelectorAll('[role="option"]'));
    expect(options.map((option) => option.textContent?.trim())).toEqual([
      '请选择物业', '同名小区（一号院）', '同名小区（二号院）',
      `同名小区（三号院）（${communitiesMock[2]!.id}）`,
      `同名小区（三号院）（${communitiesMock[3]!.id}）`,
    ]);
    expect(options.find((option) => option.getAttribute('aria-selected') === 'true')?.getAttribute('data-value'))
      .toBe(communitiesMock[1]!.id);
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
    expect(Object.prototype.hasOwnProperty.call(body, 'suitableTypes')).toBe(false);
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

  it('按原业务员移交 201 套时按 200 分批提交并汇总成功数量', async () => {
    const ids = Array.from({ length: 201 }, (_, index) => `11111111-${index.toString(16).padStart(4, '0')}-4111-8111-111111111111`);
    filterSummaryMock = {
      items: ids.map((id) => ({
        id,
        salesmanMemberId: MEMBER_ID,
        salesmanName: '测试-勿用 张三',
        plateType: 'PRIVATE',
      })),
      total: 201,
      plateTypeCounts: { PRIVATE: 201, PUBLIC: 0 },
      auditStatusCounts: { PENDING: 201, APPROVED: 0 },
    };
    housingPageMock = { items: [MASKED_ROW], total: 201 };
    const onNotice = vi.fn();
    ({ container, root } = renderTab({ onNotice }));
    await settle();

    await act(async () => {
      buttonByText(container!, '批量修改业务员').click();
    });
    await settle(4);
    const batchForm = document.body.querySelector('form[aria-label="批量修改储备房源业务员"]') as HTMLFormElement;
    expect(batchForm).toBeTruthy();
    await pickSelectOption(batchForm, '原业务员', MEMBER_ID);
    await pickSelectOption(batchForm, '目标新业务员', MEMBER_B_ID);

    await act(async () => {
      buttonByText(batchForm, '确认批量修改').click();
    });
    await settle(8);

    const batchCalls = apiRequest.mock.calls.filter(
      ([url]) => typeof url === 'string' && url.includes('/api/v1/crm/reserve-housings/batch-salesman'),
    );
    expect(batchCalls).toHaveLength(2);
    const firstBody = batchCalls[0]?.[1]?.body as { ids: string[]; oldSalesmanMemberId?: string };
    const secondBody = batchCalls[1]?.[1]?.body as { ids: string[]; oldSalesmanMemberId?: string };
    expect(firstBody.ids).toHaveLength(200);
    expect(secondBody.ids).toHaveLength(1);
    expect(firstBody.ids.length + secondBody.ids.length).toBe(201);
    expect(new Set([...firstBody.ids, ...secondBody.ids])).toEqual(new Set(ids));
    expect(firstBody.oldSalesmanMemberId).toBe(MEMBER_ID);
    expect(secondBody.oldSalesmanMemberId).toBe(MEMBER_ID);
    expect(onNotice).toHaveBeenCalledWith('批量修改业务员成功：已转移 201 条储备房源');
  });

  it('原业务员候选来自可见房源历史归属，可选中已离职人员并完成移交', async () => {
    filterSummaryMock = {
      items: [
        {
          id: DEPARTED_HOUSING_ID,
          salesmanMemberId: DEPARTED_MEMBER_ID,
          salesmanName: '测试-勿用 离职王五',
          plateType: 'PRIVATE',
        },
      ],
      total: 1,
      plateTypeCounts: { PRIVATE: 1, PUBLIC: 0 },
      auditStatusCounts: { PENDING: 1, APPROVED: 0 },
    };
    housingPageMock = { items: [MASKED_ROW], total: 1 };
    ({ container, root } = renderTab());
    await settle();

    await act(async () => {
      buttonByText(container!, '批量修改业务员').click();
    });
    await settle(4);
    const batchForm = document.body.querySelector('form[aria-label="批量修改储备房源业务员"]') as HTMLFormElement;
    expect(batchForm).toBeTruthy();

    // 受限新业务员名单里没有离职人员，但原业务员下拉必须仍能看到历史归属人。
    const oldTrigger = batchForm.querySelector('button[aria-label="原业务员"]') as HTMLButtonElement;
    await act(async () => {
      oldTrigger.click();
    });
    await settle(1);
    const oldOptions = Array.from(document.body.querySelectorAll('[role="option"]')).map((option) =>
      option.textContent?.trim(),
    );
    expect(oldOptions).toContain('测试-勿用 离职王五');
    await act(async () => {
      (
        Array.from(document.body.querySelectorAll('[role="option"]')).find(
          (option) => option.getAttribute('data-value') === DEPARTED_MEMBER_ID,
        ) as HTMLButtonElement
      ).click();
    });
    await settle(1);
    await pickSelectOption(batchForm, '目标新业务员', MEMBER_B_ID);

    await act(async () => {
      buttonByText(batchForm, '确认批量修改').click();
    });
    await settle(8);

    const batchCall = apiRequest.mock.calls.find(
      ([url]) => typeof url === 'string' && url.includes('/api/v1/crm/reserve-housings/batch-salesman'),
    );
    expect(batchCall).toBeTruthy();
    const body = batchCall?.[1]?.body as { ids: string[]; oldSalesmanMemberId?: string };
    expect(body.oldSalesmanMemberId).toBe(DEPARTED_MEMBER_ID);
    expect(body.ids).toEqual([DEPARTED_HOUSING_ID]);
  });

  it('跨页勾选不同业务员时默认原业务员留空，避免只更新其中一部分', async () => {
    housingPageMock = { items: [MASKED_ROW], total: 40 };
    filterSummaryMock = {
      items: [
        { id: HOUSING_ID, salesmanMemberId: MEMBER_ID, salesmanName: '测试-勿用 张三', plateType: 'PRIVATE' },
        { id: CROSS_PAGE_ID, salesmanMemberId: MEMBER_B_ID, salesmanName: '测试-勿用 李四', plateType: 'PRIVATE' },
      ],
      total: 2,
      plateTypeCounts: { PRIVATE: 2, PUBLIC: 0 },
      auditStatusCounts: { PENDING: 2, APPROVED: 0 },
    };
    ({ container, root } = renderTab());
    await settle();

    const firstPageCheckbox = container!.querySelector('tbody input[type="checkbox"]') as HTMLInputElement;
    await act(async () => {
      firstPageCheckbox.click();
    });
    await settle(2);

    // 切到第二页后勾选另一位业务员的房源，勾选 id 跨页保留。
    housingPageMock = {
      items: [
        {
          ...MASKED_ROW,
          id: CROSS_PAGE_ID,
          salesmanMemberId: MEMBER_B_ID,
          propertyAddress: '测试-勿用 物业地址第二页',
        },
      ],
      total: 40,
    };
    await act(async () => {
      (container!.querySelector('button[aria-label="下一页"]') as HTMLButtonElement).click();
    });
    await settle(4);
    const secondPageCheckbox = container!.querySelector('tbody input[type="checkbox"]') as HTMLInputElement;
    await act(async () => {
      secondPageCheckbox.click();
    });
    await settle(2);

    await act(async () => {
      buttonByText(container!, '批量修改业务员').click();
    });
    await settle(4);
    const batchForm = document.body.querySelector('form[aria-label="批量修改储备房源业务员"]') as HTMLFormElement;
    expect(batchForm).toBeTruthy();
    const oldTrigger = batchForm.querySelector('button[aria-label="原业务员"]') as HTMLButtonElement;
    expect(oldTrigger.textContent).toContain('不限原业务员');

    await pickSelectOption(batchForm, '目标新业务员', MEMBER_ID);
    await act(async () => {
      buttonByText(batchForm, '确认批量修改').click();
    });
    await settle(8);

    const batchCall = apiRequest.mock.calls.find(
      ([url]) => typeof url === 'string' && url.includes('/api/v1/crm/reserve-housings/batch-salesman'),
    );
    expect(batchCall).toBeTruthy();
    const body = batchCall?.[1]?.body as { ids: string[]; oldSalesmanMemberId?: string };
    expect(body.ids).toEqual(expect.arrayContaining([HOUSING_ID, CROSS_PAGE_ID]));
    expect(body.ids).toHaveLength(2);
    expect(Object.prototype.hasOwnProperty.call(body, 'oldSalesmanMemberId')).toBe(false);
  });

  it('同时勾选有业务员和未分配房源时默认原业务员留空，提交不漏改未分配记录', async () => {
    ({ container, root } = renderTab());
    await settle();

    const checkboxes = Array.from(container!.querySelectorAll('tbody input[type="checkbox"]')) as HTMLInputElement[];
    // 第一条与第三条分别是「张三」和「空业务员」旧行。
    await act(async () => {
      checkboxes[0]!.click();
    });
    await settle(1);
    await act(async () => {
      checkboxes[2]!.click();
    });
    await settle(2);

    await act(async () => {
      buttonByText(container!, '批量修改业务员').click();
    });
    await settle(4);
    const batchForm = document.body.querySelector('form[aria-label="批量修改储备房源业务员"]') as HTMLFormElement;
    expect(batchForm).toBeTruthy();
    const oldTrigger = batchForm.querySelector('button[aria-label="原业务员"]') as HTMLButtonElement;
    expect(oldTrigger.textContent).toContain('不限原业务员');

    await pickSelectOption(batchForm, '目标新业务员', MEMBER_B_ID);
    await act(async () => {
      buttonByText(batchForm, '确认批量修改').click();
    });
    await settle(8);

    const batchCall = apiRequest.mock.calls.find(
      ([url]) => typeof url === 'string' && url.includes('/api/v1/crm/reserve-housings/batch-salesman'),
    );
    expect(batchCall).toBeTruthy();
    const body = batchCall?.[1]?.body as { ids: string[]; oldSalesmanMemberId?: string };
    expect(body.ids).toEqual(expect.arrayContaining([HOUSING_ID, LEGACY_UNASSIGNED_ROW.id]));
    expect(body.ids).toHaveLength(2);
    expect(Object.prototype.hasOwnProperty.call(body, 'oldSalesmanMemberId')).toBe(false);
  });

  it('分批部分成功后刷新并只重试剩余项，不重复写入已成功批次', async () => {
    const ids = Array.from({ length: 201 }, (_, index) => `22222222-${index.toString(16).padStart(4, '0')}-4111-8111-111111111111`);
    filterSummaryMock = {
      items: ids.map((id) => ({
        id,
        salesmanMemberId: MEMBER_ID,
        salesmanName: '测试-勿用 张三',
        plateType: 'PRIVATE',
      })),
      total: 201,
      plateTypeCounts: { PRIVATE: 201, PUBLIC: 0 },
      auditStatusCounts: { PENDING: 201, APPROVED: 0 },
    };
    housingPageMock = { items: [MASKED_ROW], total: 201 };
    const onNotice = vi.fn();
    const onRefresh = vi.fn(async () => undefined);
    let failedOnce = false;
    apiRequest.mockImplementation(async (url: string, opts?: { method?: string; body?: Record<string, unknown> }) => {
      if (opts?.method === 'POST' && url.includes('batch-salesman')) {
        const body = opts.body as { ids: string[] };
        if (body.ids.length === 1 && !failedOnce) {
          failedOnce = true;
          throw new Error('模拟第二批网络失败');
        }
        return { data: { updatedCount: body.ids.length, updatedIds: body.ids } };
      }
      if (opts?.method === 'PATCH') return { data: MASKED_ROW };
      return { data: [] };
    });
    ({ container, root } = renderTab({ onNotice, onRefresh }));
    await settle();

    await act(async () => {
      buttonByText(container!, '批量修改业务员').click();
    });
    await settle(4);
    const batchForm = document.body.querySelector('form[aria-label="批量修改储备房源业务员"]') as HTMLFormElement;
    expect(batchForm).toBeTruthy();
    await pickSelectOption(batchForm, '原业务员', MEMBER_ID);
    await pickSelectOption(batchForm, '目标新业务员', MEMBER_B_ID);

    await act(async () => {
      buttonByText(batchForm, '确认批量修改').click();
    });
    await settle(10);

    // 第一批 200 条已确认成功；页面必须刷新实际状态，并明确报告成功数量与剩余项。
    expect(onRefresh).toHaveBeenCalled();
    expect(onNotice).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('已成功转移 200 条');
    expect(document.body.textContent).toContain('剩余 1 条未完成');

    const batchCallsAfterFailure = () =>
      apiRequest.mock.calls.filter(
        ([url]) => typeof url === 'string' && url.includes('/api/v1/crm/reserve-housings/batch-salesman'),
      );
    expect(batchCallsAfterFailure()).toHaveLength(2);

    // 保持弹窗打开并直接在原弹窗内重试：只提交第二批剩余的那 1 条，不再重复写入已成功的 200 条。
    await act(async () => {
      buttonByText(batchForm, '确认批量修改').click();
    });
    await settle(10);
    const retryCalls = batchCallsAfterFailure();
    expect(retryCalls).toHaveLength(3);
    const retryBody = retryCalls[2]?.[1]?.body as { ids: string[] };
    expect(retryBody.ids).toEqual([ids[200]]);
    expect(retryCalls[1]![1].body.operationId).toMatch(/^[\da-f-]{36}$/);
    expect(retryCalls[1]![1].body.operationId).not.toBe(retryCalls[0]![1].body.operationId);
    expect(retryCalls[2]![1].body).toEqual(retryCalls[1]![1].body);
    expect(onNotice).toHaveBeenCalledWith('批量修改业务员成功：已转移 201 条储备房源');
  });

  it('分批失败后卸载重挂（模拟刷新页面）再打开弹窗仍可沿用原标识重试剩余批次', async () => {
    const ids = Array.from({ length: 201 }, (_, index) => `22223333-${index.toString(16).padStart(4, '0')}-4111-8111-111111111111`);
    filterSummaryMock = {
      items: ids.map((id) => ({
        id,
        salesmanMemberId: MEMBER_ID,
        salesmanName: '测试-勿用 张三',
        plateType: 'PRIVATE',
      })),
      total: 201,
      plateTypeCounts: { PRIVATE: 201, PUBLIC: 0 },
      auditStatusCounts: { PENDING: 201, APPROVED: 0 },
    };
    housingPageMock = { items: [MASKED_ROW], total: 201 };
    const onNotice = vi.fn();
    const onRefresh = vi.fn(async () => undefined);
    let failedOnce = false;
    let canReadReceipt = true;
    apiRequest.mockImplementation(async (url: string, opts?: { method?: string; body?: Record<string, unknown> }) => {
      if (url.includes('/batch-salesman/receipt')) {
        const batchIds = opts?.body?.ids as string[];
        if (!canReadReceipt && batchIds.length === 200) throw new ApiClientError(403, 'FORBIDDEN', '权限已撤销');
        return { data: batchIds.length === 200
          ? { confirmed: true, updatedCount: batchIds.length, updatedIds: batchIds }
          : { confirmed: false } };
      }
      if (url === '/api/v1/crm/reserve-housings/filter-summary' && opts?.method === 'POST') {
        return { data: filterSummaryMock };
      }
      if (opts?.method === 'POST' && url.includes('batch-salesman')) {
        const body = opts.body as { ids: string[] };
        if (body.ids.length === 1 && !failedOnce) {
          failedOnce = true;
          throw new Error('模拟第二批网络失败');
        }
        return { data: { updatedCount: body.ids.length, updatedIds: body.ids } };
      }
      if (opts?.method === 'PATCH') return { data: MASKED_ROW };
      return { data: [] };
    });
    ({ container, root } = renderTab({ onNotice, onRefresh }));
    await settle();

    await act(async () => {
      buttonByText(container!, '批量修改业务员').click();
    });
    await settle(4);
    const batchForm = document.body.querySelector('form[aria-label="批量修改储备房源业务员"]') as HTMLFormElement;
    await pickSelectOption(batchForm, '原业务员', MEMBER_ID);
    await pickSelectOption(batchForm, '目标新业务员', MEMBER_B_ID);
    await act(async () => {
      buttonByText(batchForm, '确认批量修改').click();
    });
    await settle(10);

    const batchCalls = () =>
      apiRequest.mock.calls.filter(
        ([url]) => url === '/api/v1/crm/reserve-housings/batch-salesman',
      );
    expect(batchCalls()).toHaveLength(2);

    act(() => root!.unmount());
    container!.remove();
    ({ container, root } = renderTab({ onNotice, onRefresh }));
    await settle();
    await act(async () => buttonByText(container!, '批量修改业务员').click());
    await settle(4);
    const restoredForm = document.body.querySelector('form[aria-label="批量修改储备房源业务员"]') as HTMLFormElement;
    expect(restoredForm.textContent).toMatch(/确认上次操作的剩余批次/);
    expect(restoredForm.textContent).toMatch(/已成功转移\s*200\s*条/);
    canReadReceipt = false;
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(restoredForm.textContent).not.toContain('已成功转移');
    expect(restoredForm.textContent).toContain('已保留原批次');
    expect(buttonByText(restoredForm, '结束本次移交').disabled).toBe(false);
    expect(buttonByText(restoredForm, '确认批量修改').disabled).toBe(true);
    canReadReceipt = true;
    await act(async () => buttonByText(restoredForm, '重新核验').click());
    await act(async () => {
      buttonByText(restoredForm, '确认批量修改').click();
    });
    await settle(10);
    const retryCalls = batchCalls();
    expect(retryCalls).toHaveLength(3);
    expect(retryCalls[2]![1].body).toEqual(retryCalls[1]![1].body);
    expect(onNotice).toHaveBeenCalledWith('批量修改业务员成功：已转移 201 条储备房源');
  });

  it('有权看价但只改备注时，编辑请求体不带打开草稿时的 expectedPrice', async () => {
    housingPageMock = { items: [{ ...MASKED_ROW, expectedPrice: '1800.00' }], total: 1 };
    filterSummaryMock = {
      items: [{ id: HOUSING_ID, salesmanMemberId: MEMBER_ID, plateType: 'PRIVATE' }],
      total: 1,
      plateTypeCounts: { PRIVATE: 1, PUBLIC: 0 },
      auditStatusCounts: { PENDING: 1, APPROVED: 0 },
    };
    ({ container, root } = renderTab());
    await settle();

    const moreButton = Array.from(container!.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === '更多',
    );
    expect(moreButton).toBeTruthy();
    await act(async () => {
      moreButton!.click();
    });
    await settle(4);
    await act(async () => {
      buttonByText(document.body, '编辑资料').click();
    });
    await settle(4);
    const form = document.body.querySelector('form[aria-label="编辑储备房源"]') as HTMLFormElement | null;
    expect(form).toBeTruthy();
    const priceInput = form!.querySelector('input[aria-label="业主报价"]') as HTMLInputElement;
    expect(priceInput.value).toBe('1800.00');

    const remark = form!.querySelector('textarea[aria-label="备注"]') as HTMLTextAreaElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      setter?.call(remark, '测试-勿用 只改备注不动报价');
      remark.dispatchEvent(new Event('input', { bubbles: true }));
      remark.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle(2);

    await act(async () => {
      buttonByText(form!, '保存修改').click();
    });
    await settle(6);

    const patchCall = apiRequest.mock.calls.find(
      ([url, opts]) => typeof url === 'string' && url.includes(HOUSING_ID) && opts?.method === 'PATCH',
    );
    expect(patchCall).toBeTruthy();
    const body = patchCall?.[1]?.body as Record<string, unknown>;
    expect(body.remark).toBe('测试-勿用 只改备注不动报价');
    expect(Object.prototype.hasOwnProperty.call(body, 'expectedPrice')).toBe(false);
  });

  it('展开区的报价与录入日期筛选生效时回到第一页', async () => {
    housingPageMock = { items: [MASKED_ROW], total: 40 };
    ({ container, root } = renderTab());
    await settle();

    const lastHousingQuery = () => {
      const keys = observed.queryKeys.filter((key) => key[0] === 'reserve-housings');
      return String(keys[keys.length - 1]?.[2] ?? '');
    };

    await act(async () => {
      (container!.querySelector('button[aria-label="下一页"]') as HTMLButtonElement).click();
    });
    await settle(3);
    expect(lastHousingQuery()).toContain('page=2');

    await act(async () => {
      buttonByText(container!, '展开').click();
    });
    await settle(2);
    const priceMin = container!.querySelector('input[aria-label="更多筛选报价下限"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(priceMin, '5000');
      priceMin.dispatchEvent(new Event('input', { bubbles: true }));
      priceMin.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle(3);
    expect(lastHousingQuery()).toContain('page=1');
    expect(lastHousingQuery()).toContain('priceMin=5000');

    await act(async () => {
      (container!.querySelector('button[aria-label="下一页"]') as HTMLButtonElement).click();
    });
    await settle(3);
    expect(lastHousingQuery()).toContain('page=2');

    const createdFrom = container!.querySelector('input[aria-label="更多筛选录入时间起"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(createdFrom, '2026-11-01');
      createdFrom.dispatchEvent(new Event('input', { bubbles: true }));
      createdFrom.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle(3);
    expect(lastHousingQuery()).toContain('page=1');
    expect(lastHousingQuery()).toContain('createdFrom=2026-11-01');
  });

  it('非法报价格式立即提示并禁用批量修改与导出', async () => {
    housingPageMock = { items: [MASKED_ROW], total: 40 };
    ({ container, root } = renderTab());
    await settle();

    await act(async () => {
      buttonByText(container!, '展开').click();
    });
    await settle(2);
    const priceMin = container!.querySelector('input[aria-label="更多筛选报价下限"]') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(priceMin, '1,500');
      priceMin.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect((buttonByText(container!, '批量修改业务员') as HTMLButtonElement).disabled).toBe(true);
    expect((buttonByText(container!, '导出房源') as HTMLButtonElement).disabled).toBe(true);
    expect(container!.querySelector('[role="alert"]')?.textContent).toMatch(/报价格式有误/);
  });

  it('按门店搜索操作日志后关闭再重开：控件与请求同时清空筛选', async () => {
    ({ container, root } = renderTab());
    await settle();

    await act(async () => {
      buttonByText(container!, '操作日志').click();
    });
    await settle(2);
    const firstDialog = document.body.querySelector('[role="dialog"][aria-label="操作日志"]') as HTMLElement;
    expect(firstDialog).toBeTruthy();
    await pickSelectOption(firstDialog, '操作日志店面', STORE_ID);
    await act(async () => {
      buttonByText(firstDialog, '搜索').click();
    });
    await settle(3);

    const firstSearch = apiRequest.mock.calls
      .filter(([url]) => typeof url === 'string' && url.includes('/reserve-housings/operation-logs'))
      .pop();
    expect(String(firstSearch?.[0])).toContain(`storeId=${STORE_ID}`);

    await act(async () => {
      (document.body.querySelector('button[aria-label="关闭操作日志"]') as HTMLButtonElement).click();
    });
    await settle(2);
    await act(async () => {
      buttonByText(container!, '操作日志').click();
    });
    await settle(3);

    const reopened = document.body.querySelector('[role="dialog"][aria-label="操作日志"]') as HTMLElement;
    expect(reopened).toBeTruthy();
    const storeTrigger = reopened.querySelector('button[aria-label="操作日志店面"]') as HTMLButtonElement;
    expect(storeTrigger.textContent).toContain('全部店面');
    const lastCall = apiRequest.mock.calls
      .filter(([url]) => typeof url === 'string' && url.includes('/reserve-housings/operation-logs'))
      .pop();
    expect(String(lastCall?.[0])).not.toContain('storeId=');
  });

  it('切换工作范围后不恢复旧范围下未完成的批量改派计划', async () => {
    const ids = Array.from({ length: 201 }, (_, index) => `33334444-${index.toString(16).padStart(4, '0')}-4111-8111-111111111111`);
    filterSummaryMock = {
      items: ids.map((id) => ({ id, salesmanMemberId: MEMBER_ID, plateType: 'PRIVATE' })),
      total: 201,
      plateTypeCounts: { PRIVATE: 201, PUBLIC: 0 },
      auditStatusCounts: { PENDING: 201, APPROVED: 0 },
    };
    apiRequest.mockImplementation(async (url: string, opts?: { method?: string; body?: Record<string, unknown> }) => {
      if (opts?.method === 'POST' && url.includes('batch-salesman')) {
        const body = opts.body as { ids: string[] };
        if (body.ids.length === 1) throw new Error('模拟网络中断');
        return { data: { updatedCount: body.ids.length, updatedIds: body.ids } };
      }
      return { data: [] };
    });

    ({ container, root } = renderTab({
      profileWorkContext: { workScopeMode: 'COMPANY', currentWorkCityId: null, currentWorkStoreId: null },
    }));
    await settle();
    await act(async () => buttonByText(container!, '批量修改业务员').click());
    await settle(4);
    const batchForm = document.body.querySelector('form[aria-label="批量修改储备房源业务员"]') as HTMLFormElement;
    await pickSelectOption(batchForm, '原业务员', MEMBER_ID);
    await pickSelectOption(batchForm, '目标新业务员', MEMBER_B_ID);
    await act(async () => buttonByText(batchForm, '确认批量修改').click());
    await settle(10);

    // 切到单店工作范围重新渲染并打开弹窗，不应恢复公司范围下的剩余批次计划。
    act(() => root!.unmount());
    container!.remove();
    ({ container, root } = renderTab({
      profileWorkContext: { workScopeMode: 'STORE', currentWorkCityId: 'city-1', currentWorkStoreId: STORE_ID },
    }));
    await settle();
    await act(async () => buttonByText(container!, '批量修改业务员').click());
    await settle(4);
    const storeForm = document.body.querySelector('form[aria-label="批量修改储备房源业务员"]') as HTMLFormElement;
    expect(storeForm.textContent).not.toMatch(/确认上次操作的剩余批次/);
  });

  it('未勾选按筛选移交时携带当前筛选条件，且部分命中与末批失败时保留确认跳过项与待确认项', async () => {
    const ids = Array.from({ length: 201 }, (_, index) => `55556666-${index.toString(16).padStart(4, '0')}-4111-8111-111111111111`);
    const skippedId = ids[199]!;
    filterSummaryMock = {
      items: ids.map((id) => ({ id, salesmanMemberId: MEMBER_ID, plateType: 'PRIVATE' })),
      total: 201,
      plateTypeCounts: { PRIVATE: 201, PUBLIC: 0 },
      auditStatusCounts: { PENDING: 201, APPROVED: 0 },
    };
    housingPageMock = { items: [MASKED_ROW], total: 201 };
    const onNotice = vi.fn();
    let failedSecondBatchOnce = false;
    apiRequest.mockImplementation(async (url: string, opts?: { method?: string; body?: Record<string, unknown> }) => {
      if (opts?.method === 'POST' && url.endsWith('/filter-summary')) {
        return { data: { items: [{ id: skippedId }] } };
      }
      if (opts?.method === 'POST' && url.includes('batch-salesman')) {
        const body = opts.body as { ids: string[] };
        if (body.ids.length === 200) {
          // 首批 200 条中仅 199 条命中，skippedId 未移交。
          const updatedIds = body.ids.filter((id) => id !== skippedId);
          return { data: { updatedCount: updatedIds.length, updatedIds } };
        }
        if (!failedSecondBatchOnce) {
          failedSecondBatchOnce = true;
          throw new Error('模拟末批超时');
        }
        return { data: { updatedCount: body.ids.length, updatedIds: body.ids } };
      }
      return { data: [] };
    });

    ({ container, root } = renderTab({ onNotice }));
    await settle();
    await act(async () => buttonByText(container!, '展开').click());
    await settle(2);
    const priceMin = container!.querySelector('input[aria-label="更多筛选报价下限"]') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(priceMin, '2000');
      priceMin.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle(2);

    await act(async () => buttonByText(container!, '批量修改业务员').click());
    await settle(4);
    const batchForm = document.body.querySelector('form[aria-label="批量修改储备房源业务员"]') as HTMLFormElement;
    await pickSelectOption(batchForm, '原业务员', MEMBER_ID);
    await pickSelectOption(batchForm, '目标新业务员', MEMBER_B_ID);
    await act(async () => buttonByText(batchForm, '确认批量修改').click());
    await settle(10);

    const calls = () =>
      apiRequest.mock.calls.filter(
        ([url]) => typeof url === 'string' && url.includes('/api/v1/crm/reserve-housings/batch-salesman'),
      );
    expect(calls()).toHaveLength(2);
    expect(calls()[0]![1].body.filters).toEqual({ priceMin: '2000' });
    expect(calls()[1]![1].body.filters).toEqual({ priceMin: '2000' });
    expect(document.body.textContent).toContain('已成功转移 199 条');
    expect(document.body.textContent).toContain('已确认跳过 1 条');
    expect(document.body.textContent).toContain('待确认剩余 1 条');
    expect(document.body.textContent).toContain(skippedId);
    expect(container!.textContent).toContain('批量修改业务员 (2)');

    // 在弹窗内原地重试：只发末批 1 条且带相同 filters，不重发首批或 skippedId。
    await act(async () => buttonByText(batchForm, '确认批量修改').click());
    await settle(10);
    expect(calls()).toHaveLength(3);
    expect(calls()[2]![1].body.ids).toEqual([ids[200]]);
    expect(calls()[2]![1].body.filters).toEqual({ priceMin: '2000' });
    // 完成后确认跳过项仍保留勾选以便用户核对。
    expect(container!.textContent).toContain('批量修改业务员 (1)');
    expect(onNotice).toHaveBeenCalledWith(
      '批量修改业务员完成：已转移 200 条，已确认跳过 1 条未移交储备房源（已保留勾选以便核对）',
    );
  });

  it('存量房源 detailInfo.squareness 含非字符串异常值时仍可打开编辑并保存备注', async () => {
    const malformedRow: ReserveHousingRow = {
      ...LEGACY_UNASSIGNED_ROW,
      id: '11111111-9999-4111-8111-111111111111',
      propertyAddress: '测试-勿用 异常squareness行',
      detailInfo: { squareness: 123, lighting: '通透' },
    };
    housingPageMock = { items: [malformedRow], total: 1 };
    filterSummaryMock = {
      items: [{ id: malformedRow.id, salesmanMemberId: null, plateType: 'PRIVATE' }],
      total: 1,
      plateTypeCounts: { PRIVATE: 1, PUBLIC: 0 },
      auditStatusCounts: { PENDING: 1, APPROVED: 0 },
    };
    ({ container, root } = renderTab());
    await settle();

    const moreBtn = Array.from(container!.querySelectorAll('button')).find((b) => b.textContent?.trim() === '更多');
    expect(moreBtn).toBeTruthy();
    await act(async () => moreBtn!.click());
    await settle(4);
    await act(async () => buttonByText(document.body, '编辑资料').click());
    await settle(4);

    const form = document.body.querySelector('form[aria-label="编辑储备房源"]') as HTMLFormElement | null;
    expect(form).toBeTruthy();
    const remark = form!.querySelector('textarea[aria-label="备注"]') as HTMLTextAreaElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(remark, '测试-勿用 异常详情可改备注');
      remark.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle(2);
    await act(async () => buttonByText(form!, '保存修改').click());
    await settle(6);

    const patchCall = apiRequest.mock.calls.find(
      ([url, opts]) => typeof url === 'string' && url.includes(malformedRow.id) && opts?.method === 'PATCH',
    );
    expect(patchCall).toBeTruthy();
    expect(patchCall![1].body).toEqual({ remark: '测试-勿用 异常详情可改备注' });
  });

  it('同店分组授权撤销或恢复前未完成核验时绝不展示旧 skippedIds，且兼容旧格式恢复键', async () => {
    const GROUP_A = '11111111-0003-4000-8000-000000000001';
    const REVOKED_SKIPPED_ID = '99999999-aaaa-4111-8111-111111111111';
    const REVOKED_BATCH_ID = '99999999-bbbb-4111-8111-111111111111';

    // 场景 A：profilePermissionScope 中的同店分组授权被撤销后，恢复键变化，不恢复旧计划与 skippedIds。
    const oldPermissionKey = `crm.housing-transfer/${COMPANY_ID}/${MEMBER_ID}/default/0:STORE:${STORE_ID}::ALL::${STORE_ID}:${GROUP_A}`;
    sessionStorage.setItem(
      oldPermissionKey,
      JSON.stringify({
        assignment: { oldSalesmanMemberId: MEMBER_ID, newSalesmanMemberId: MEMBER_B_ID, newFollowerMemberId: '' },
        batches: [{ operationId: '11111111-1111-4111-8111-111111111112', ids: [REVOKED_BATCH_ID] }],
        transferredIds: [],
        skippedIds: [REVOKED_SKIPPED_ID],
      }),
    );

    ({ container, root } = renderTab({
      profilePermissionScope: {
        dataRange: 'STORE',
        storeId: STORE_ID,
        groupId: null,
        isSuperManager: false,
        visibleRangePolicy: { primaryScopeMode: 'ALL', canSeeStoreIds: [STORE_ID], canSeeStoreGroupIds: [] },
      },
    }));
    await settle();
    await act(async () => buttonByText(container!, '批量修改业务员').click());
    await settle(6);

    let batchForm = document.body.querySelector('form[aria-label="批量修改储备房源业务员"]') as HTMLFormElement;
    expect(batchForm.textContent?.includes(REVOKED_SKIPPED_ID)).toBe(false);
    expect(batchForm.textContent?.includes('确认上次操作的剩余批次')).toBe(false);
    expect(container!.textContent?.includes('批量修改业务员 (')).toBe(false);

    act(() => root!.unmount());
    container!.remove();
    sessionStorage.clear();

    // 场景 B：当前恢复键存在旧计划但当前列表 / 摘要已找不到该房源（如后台刚撤销分组授权），
    // 打开弹窗先核验首批回执，再核验候选；本次无法继续时应由用户明确结束。
    let resolveVerify!: (value: unknown) => void;
    let forbidCandidates = false;
    apiRequest.mockImplementation(async (url: string) => {
      if (url.includes('/batch-salesman/receipt')) return { data: { confirmed: false } };
      if (typeof url === 'string' && url.includes('/api/v1/crm/reserve-housings/filter-summary')) {
        if (forbidCandidates) throw new ApiClientError(403, 'FORBIDDEN', '候选权限已撤销');
        return await new Promise((resolve) => {
          resolveVerify = resolve;
        });
      }
      return { data: [] };
    });

    const currentKey = `crm.housing-transfer/${COMPANY_ID}/${MEMBER_ID}/default/default`;
    sessionStorage.setItem(
      currentKey,
      JSON.stringify({
        assignment: { oldSalesmanMemberId: MEMBER_ID, newSalesmanMemberId: MEMBER_B_ID, newFollowerMemberId: '' },
        batches: [{ operationId: '11111111-1111-4111-8111-111111111113', ids: [REVOKED_BATCH_ID] }],
        transferredIds: [],
        skippedIds: [REVOKED_SKIPPED_ID],
      }),
    );

    ({ container, root } = renderTab());
    await settle();
    await act(async () => buttonByText(container!, '批量修改业务员').click());
    await settle(2);

    // 核验尚未返回前不得展示旧计划、旧 skippedIds 或勾选旧 ID。
    batchForm = document.body.querySelector('form[aria-label="批量修改储备房源业务员"]') as HTMLFormElement;
    expect(batchForm.textContent?.includes(REVOKED_SKIPPED_ID)).toBe(false);
    expect(batchForm.textContent?.includes('正在核验待恢复批量移交计划的权限')).toBe(true);
    expect(container!.textContent?.includes('批量修改业务员 (')).toBe(false);

    // 服务端核验仅返回当前授权 ID（不包含旧批次与 skippedId），拒绝恢复。
    await act(async () => {
      resolveVerify({ data: { items: [{ id: HOUSING_ID }] } });
    });
    await settle(4);
    expect(batchForm.textContent?.includes(REVOKED_SKIPPED_ID)).toBe(false);
    expect(batchForm.textContent?.includes('原未完成移交计划无法恢复')).toBe(true);
    expect(sessionStorage.getItem(currentKey)).not.toBeNull();
    forbidCandidates = true;
    await act(async () => buttonByText(batchForm, '重新核验').click());
    expect(buttonByText(batchForm, '结束本次移交').disabled).toBe(false);
    expect(batchForm.textContent).not.toContain(REVOKED_SKIPPED_ID);
    await act(async () => buttonByText(batchForm, '结束本次移交').click());
    expect(sessionStorage.getItem(currentKey)).toBeNull();

    act(() => root!.unmount());
    container!.remove();
    sessionStorage.clear();

    // 场景 C：兼容 7518189 旧格式恢复键，经服务端核验仍有权时安全恢复并沿用原 operationId。
    const LEGACY_OP = 'legacy-op-1234567890';
    const legacyKey = `crm.housing-transfer/${COMPANY_ID}/${MEMBER_ID}`;
    sessionStorage.setItem(
      legacyKey,
      JSON.stringify({
        assignment: { oldSalesmanMemberId: MEMBER_ID, newSalesmanMemberId: MEMBER_B_ID, newFollowerMemberId: '' },
        batches: [{ operationId: LEGACY_OP, ids: [HOUSING_ID] }],
      }),
    );
    apiRequest.mockImplementation(async (url: string, opts?: { method?: string; body?: Record<string, unknown> }) => {
      if (url.includes('/batch-salesman/receipt')) return { data: { confirmed: false } };
      if (typeof url === 'string' && url.includes('/api/v1/crm/reserve-housings/filter-summary')) {
        return { data: { items: [{ id: HOUSING_ID }] } };
      }
      if (opts?.method === 'POST' && url.includes('batch-salesman')) {
        const body = opts.body as { ids?: string[] } | undefined;
        return { data: { updatedCount: body?.ids?.length ?? 1, updatedIds: body?.ids ?? [] } };
      }
      return { data: [] };
    });

    ({ container, root } = renderTab());
    await settle();
    await act(async () => buttonByText(container!, '批量修改业务员').click());
    await settle(6);

    batchForm = document.body.querySelector('form[aria-label="批量修改储备房源业务员"]') as HTMLFormElement;
    expect(batchForm.textContent).toMatch(/确认上次操作的剩余批次/);
    await act(async () => buttonByText(batchForm, '确认批量修改').click());
    await settle(8);

    const legacyCall = apiRequest.mock.calls.find(
      ([url, opts]) => url === '/api/v1/crm/reserve-housings/batch-salesman' && opts?.method === 'POST',
    );
    expect(legacyCall?.[1]?.body?.operationId).toBe(LEGACY_OP);
    expect(legacyCall?.[1]?.body?.ids).toEqual([HOUSING_ID]);
  });

  it('恢复时用服务端和回执核验已移出的第一批，核验失败时保留原标识及后续批次', async () => {
    const noLongerVisibleId = '99999999-aaaa-4111-8111-111111111112';
    const unverifiedId = '99999999-aaaa-4111-8111-111111111113';
    const firstOperationId = '11111111-1111-4111-8111-111111111120';
    const laterOperationId = '11111111-1111-4111-8111-111111111121';
    const storageKey = `crm.housing-transfer/${COMPANY_ID}/${MEMBER_ID}/default/default`;
    const plan = JSON.stringify({
      assignment: { oldSalesmanMemberId: '', newSalesmanMemberId: MEMBER_B_ID, newFollowerMemberId: '' },
      batches: [
        { operationId: firstOperationId, ids: [HOUSING_ID, noLongerVisibleId] },
        { operationId: laterOperationId, ids: [CROSS_PAGE_ID] },
      ],
      transferredIds: [unverifiedId],
      skippedIds: [],
    });
    sessionStorage.setItem(storageKey, plan);
    filterSummaryMock.items = [HOUSING_ID, CROSS_PAGE_ID].map((id) => ({
      id, salesmanMemberId: MEMBER_ID, plateType: 'PRIVATE',
    }));
    const path = '/api/v1/crm/reserve-housings/batch-salesman';
    let verifyFailed = false;
    apiRequest.mockImplementation(async (url: string, opts?: { body?: { ids: string[] } }) => {
      if (url.endsWith('/filter-summary')) return { data: { items: [{ id: CROSS_PAGE_ID }] } };
      if (url === path + '/receipt?includeResult=true') {
        if (!verifyFailed) {
          verifyFailed = true;
          throw new Error('回执查询网络错误');
        }
        return { data: { confirmed: true, updatedCount: 1, updatedIds: [HOUSING_ID] } };
      }
      const ids = opts?.body?.ids ?? [];
      return { data: { updatedCount: ids.length, updatedIds: ids } };
    });

    ({ container, root } = renderTab());
    await settle();
    await act(async () => buttonByText(container!, '批量修改业务员').click());
    await settle(4);
    const form = document.body.querySelector('form[aria-label="批量修改储备房源业务员"]') as HTMLFormElement;
    expect(form.textContent).toContain('已保留原批次');
    expect((buttonByText(form, '确认批量修改') as HTMLButtonElement).disabled).toBe(true);
    expect(sessionStorage.getItem(storageKey)).toBe(plan);
    expect(apiRequest).not.toHaveBeenCalledWith('/api/v1/crm/reserve-housings/filter-summary', expect.anything());
    expect(apiRequest.mock.calls.filter(([url]) => url === path)).toHaveLength(0);

    await act(async () => buttonByText(form, '重新核验').click());
    await settle(4);
    expect(apiRequest).toHaveBeenCalledWith('/api/v1/crm/reserve-housings/filter-summary', {
      method: 'POST', body: { ids: [CROSS_PAGE_ID], filters: undefined, oldSalesmanMemberId: undefined },
    });
    expect(form.textContent).toContain('确认上次操作的剩余批次');
    expect(form.textContent).toMatch(/已成功转移\s*1\s*条/);
    expect(form.textContent).toMatch(/已确认跳过\s*1\s*条/);
    expect(form.textContent).toContain('历史结果待核实：转移 1 条');
    expect(JSON.parse(sessionStorage.getItem(storageKey)!).unverifiedResult.transferredIds).toEqual([unverifiedId]);
    expect(form.textContent).not.toContain(noLongerVisibleId);
    expect(form.textContent).not.toContain(unverifiedId);
    await act(async () => buttonByText(form, '确认批量修改').click());
    await settle(6);
    const writes = apiRequest.mock.calls.filter(([url]) => url === path).map(([, opts]) => opts?.body);
    expect(writes.map((body) => [body?.operationId, body?.ids])).toEqual([
      [laterOperationId, [CROSS_PAGE_ID]],
    ]);
    expect(sessionStorage.getItem(storageKey)).toBeNull();
    expect(container!.textContent).not.toContain('批量修改业务员 (');
  });

  it('恢复时一个已完成批次失权后仍核验其余批次，分别展示已核实小计和待核实结果', async () => {
    const deniedId = '99999999-aaaa-4111-8111-111111111114';
    const unknownId = '99999999-aaaa-4111-8111-111111111115';
    const skippedId = '99999999-aaaa-4111-8111-111111111116';
    const denied = { operationId: '11111111-1111-4111-8111-111111111124', ids: [deniedId, unknownId] };
    const available = { operationId: '11111111-1111-4111-8111-111111111125', ids: [HOUSING_ID, skippedId] };
    const unconfirmed = { operationId: '11111111-1111-4111-8111-111111111126', ids: [CROSS_PAGE_ID] };
    const storageKey = `crm.housing-transfer/${COMPANY_ID}/${MEMBER_ID}/default/default`;
    const plan = JSON.stringify({
      assignment: { oldSalesmanMemberId: '', newSalesmanMemberId: MEMBER_B_ID, newFollowerMemberId: '' },
      batches: [unconfirmed],
      completedBatches: [denied, available],
      transferredIds: [deniedId, HOUSING_ID],
      skippedIds: [skippedId],
    });
    sessionStorage.setItem(storageKey, plan);
    const path = '/api/v1/crm/reserve-housings/batch-salesman';
    const receiptPath = path + '/receipt?includeResult=true';
    apiRequest.mockImplementation(async (url: string, opts?: { body?: { operationId?: string } }) => {
      if (url.endsWith('/filter-summary')) return { data: { items: [{ id: skippedId }] } };
      if (url === receiptPath) {
        if (opts?.body?.operationId === denied.operationId) throw new ApiClientError(403, 'FORBIDDEN', '权限已撤销');
        const updatedIds = [opts?.body?.operationId === available.operationId ? HOUSING_ID : CROSS_PAGE_ID];
        return { data: { confirmed: true, updatedCount: 1, updatedIds } };
      }
      return { data: [] };
    });

    ({ container, root } = renderTab());
    await settle();
    await act(async () => buttonByText(container!, '批量修改业务员').click());
    await settle(4);
    const form = document.body.querySelector('form[aria-label="批量修改储备房源业务员"]') as HTMLFormElement;
    expect(apiRequest.mock.calls.filter(([url]) => url === receiptPath).map(([, opts]) => opts?.body?.operationId))
      .toEqual([unconfirmed.operationId, denied.operationId, available.operationId]);
    expect(form.textContent).toMatch(/已成功转移\s*2\s*条/);
    expect(form.textContent).toMatch(/已确认跳过\s*1\s*条/);
    expect(form.textContent).toContain('历史结果待核实：转移 1 条');
    expect(form.textContent).toMatch(/另有\s*1\s*条历史结果待核实/);
    expect(form.textContent).toContain(skippedId);
    expect(form.textContent).not.toContain(deniedId);
    expect(form.textContent).not.toContain(unknownId);
    expect(buttonByText(form, '确认批量修改').disabled).toBe(true);
    expect(sessionStorage.getItem(storageKey)).toBe(plan);
    await act(async () => buttonByText(form, '结束本次移交').click());
    expect(sessionStorage.getItem(storageKey)).toBeNull();
    expect(apiRequest.mock.calls.filter(([url]) => url === path)).toHaveLength(0);
  });

  it('最后一批已写入后若跳过项核验断网，保留只读核验入口和原回执', async () => {
    const skippedAddress = '测试-勿用 待核验跳过房源';
    housingPageMock = { items: [MASKED_ROW, { ...MASKED_ROW, id: CROSS_PAGE_ID, propertyAddress: skippedAddress }], total: 2 };
    filterSummaryMock.items = [HOUSING_ID, CROSS_PAGE_ID].map((id) => ({ id, plateType: 'PRIVATE', salesmanMemberId: MEMBER_ID }));
    const storageKey = `crm.housing-transfer/${COMPANY_ID}/${MEMBER_ID}/default/default`;
    const path = '/api/v1/crm/reserve-housings/batch-salesman';
    const receiptPath = path + '/receipt?includeResult=true';
    const summaryPath = '/api/v1/crm/reserve-housings/filter-summary';
    let canCheckSkipped = false;
    apiRequest.mockImplementation(async (url: string) => {
      const data = { updatedCount: 1, updatedIds: [HOUSING_ID] };
      if (url === path) return { data };
      if (url === receiptPath) return { data: { ...data, confirmed: true } };
      if (url === summaryPath) {
        if (!canCheckSkipped) throw new Error('跳过项核验网络错误');
        return { data: { items: [{ id: CROSS_PAGE_ID }] } };
      }
      return { data: [] };
    });
    const onNotice = vi.fn();
    ({ container, root } = renderTab({ onNotice }));
    await settle();
    const checkboxes = Array.from(container!.querySelectorAll<HTMLInputElement>('tbody input[type="checkbox"]'));
    expect(checkboxes).toHaveLength(2);
    await act(async () => checkboxes.forEach((checkbox) => checkbox.click()));
    await act(async () => buttonByText(container!, '批量修改业务员').click());
    const form = document.body.querySelector('form[aria-label="批量修改储备房源业务员"]') as HTMLFormElement;
    await act(async () => buttonByText(form, '确认批量修改').click());
    await settle(4);

    const writes = apiRequest.mock.calls.filter(([url]) => url === path);
    expect(writes).toHaveLength(1);
    const originalBody = writes[0]![1].body;
    const savedPlan = JSON.parse(sessionStorage.getItem(storageKey)!);
    expect(savedPlan.batches).toEqual([]);
    expect(savedPlan.completedBatches).toEqual([{ operationId: originalBody.operationId, ids: [HOUSING_ID, CROSS_PAGE_ID] }]);
    expect(savedPlan.transferredIds).toEqual([HOUSING_ID]);
    expect(savedPlan.skippedIds).toEqual([CROSS_PAGE_ID]);
    expect(form.textContent).toMatch(/已成功转移\s*1\s*条/);
    expect(form.textContent).toMatch(/已确认跳过\s*1\s*条/);
    expect(form.textContent).not.toContain(skippedAddress);
    expect(form.textContent).not.toContain(CROSS_PAGE_ID);
    expect(checkboxes.every((checkbox) => !checkbox.checked)).toBe(true);
    expect(buttonByText(form, '确认批量修改').disabled).toBe(true);
    expect(onNotice).toHaveBeenCalledWith('批量修改业务员完成：已转移 1 条，已确认跳过 1 条未移交储备房源');

    canCheckSkipped = true;
    await act(async () => buttonByText(form, '重新核验').click());
    await settle(4);
    expect(apiRequest).toHaveBeenCalledWith(receiptPath, { method: 'POST', body: originalBody });
    expect(apiRequest).toHaveBeenCalledWith(summaryPath, {
      method: 'POST', body: { ids: [CROSS_PAGE_ID], filters: undefined, oldSalesmanMemberId: undefined },
    });
    expect(form.textContent).toContain(skippedAddress);
    expect(buttonByText(form, '确认批量修改').disabled).toBe(true);
    await act(async () => buttonByText(form, '结束本次移交').click());
    expect(sessionStorage.getItem(storageKey)).toBeNull();
    expect(checkboxes.map((checkbox) => checkbox.checked)).toEqual([false, true]);
    expect(apiRequest.mock.calls.filter(([url]) => url === path)).toHaveLength(1);
  });

  it('切换企业后，旧企业未结束的批量改派成功或失败回调均不得把旧勾选与提示写回新页面', async () => {
    const COMPANY_B_ID = '22222222-2222-4222-8222-222222222222';
    const ids = Array.from({ length: 201 }, (_, index) => `66667777-${index.toString(16).padStart(4, '0')}-4111-8111-111111111111`);
    filterSummaryMock = {
      items: ids.map((id) => ({ id, salesmanMemberId: MEMBER_ID, plateType: 'PRIVATE' })),
      total: 201,
      plateTypeCounts: { PRIVATE: 201, PUBLIC: 0 },
      auditStatusCounts: { PENDING: 201, APPROVED: 0 },
    };

    let rejectInFlight!: (reason: Error) => void;
    let resolveSecondSuccess!: (value: unknown) => void;
    let callNum = 0;
    apiRequest.mockImplementation(async (url: string, opts?: { method?: string }) => {
      if (opts?.method === 'POST' && url.includes('batch-salesman')) {
        callNum += 1;
        if (callNum === 1) {
          return await new Promise((_resolve, reject) => {
            rejectInFlight = reject;
          });
        }
        return await new Promise((resolve) => {
          resolveSecondSuccess = resolve;
        });
      }
      return { data: [] };
    });

    const onNotice = vi.fn();
    const onError = vi.fn();
    const onRefresh = vi.fn(async () => undefined);
    const propsBase = {
      tabButtons: <span>页签</span>,
      canBatchSalesman: true,
      onOpenProtectSettings: vi.fn(),
      onOpenRankings: vi.fn(),
      onRefresh,
      onNotice,
      onError,
      memberMap: new Map(MEMBERS.map((m) => [m.id, m.displayName])),
      members: MEMBERS,
      profileDisplayName: '测试-勿用 张三',
      profileMemberId: MEMBER_ID,
      rankings: undefined,
    };

    const host = document.createElement('div');
    container = host;
    document.body.appendChild(host);
    const localRoot = createRoot(host);
    root = localRoot;
    act(() => {
      localRoot.render(<ReserveHousingTab {...propsBase} profileCompanyId={COMPANY_ID} />);
    });
    await settle();

    await act(async () => buttonByText(host, '批量修改业务员').click());
    await settle(4);
    const batchForm = document.body.querySelector('form[aria-label="批量修改储备房源业务员"]') as HTMLFormElement;
    await pickSelectOption(batchForm, '原业务员', MEMBER_ID);
    await pickSelectOption(batchForm, '目标新业务员', MEMBER_B_ID);
    await act(async () => buttonByText(batchForm, '确认批量修改').click());
    await settle(2);

    // 请求尚未结束时切换到新企业，随后让旧请求失败：绝不把旧勾选、错误提示或刷新写回新页面。
    act(() => {
      localRoot.render(<ReserveHousingTab {...propsBase} profileCompanyId={COMPANY_B_ID} />);
    });
    await settle(2);

    await act(async () => {
      rejectInFlight(new Error('旧企业网络超时'));
    });
    await settle(6);

    expect(host.textContent?.includes('批量修改业务员 (')).toBe(false);
    expect(document.body.querySelector('form[aria-label="批量修改储备房源业务员"]')).toBeNull();
    expect(onNotice).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(onRefresh).not.toHaveBeenCalled();

    // 在新企业 B 重新发起一次请求并切回企业 A，再让 B 的成功回调返回：
    // 不得续发第二批，也不得把 B 的结果写回企业 A 页面。
    filterSummaryMock = {
      items: [{ id: HOUSING_ID, salesmanMemberId: MEMBER_ID, plateType: 'PRIVATE' }],
      total: 1,
      plateTypeCounts: { PRIVATE: 1, PUBLIC: 0 },
      auditStatusCounts: { PENDING: 1, APPROVED: 0 },
    };
    await act(async () => buttonByText(host, '批量修改业务员').click());
    await settle(4);
    const formB = document.body.querySelector('form[aria-label="批量修改储备房源业务员"]') as HTMLFormElement;
    await pickSelectOption(formB, '原业务员', MEMBER_ID);
    await pickSelectOption(formB, '目标新业务员', MEMBER_B_ID);
    await act(async () => buttonByText(formB, '确认批量修改').click());
    await settle(2);
    const companyBKey = `crm.housing-transfer/${COMPANY_B_ID}/${MEMBER_ID}/default/default`;
    const companyBPlan = sessionStorage.getItem(companyBKey);
    expect(companyBPlan).not.toBeNull();

    act(() => {
      localRoot.render(<ReserveHousingTab {...propsBase} profileCompanyId={COMPANY_ID} />);
    });
    await settle(2);

    await act(async () => {
      resolveSecondSuccess({ data: { updatedCount: 1, updatedIds: [HOUSING_ID] } });
    });
    await settle(6);

    expect(onNotice).not.toHaveBeenCalled();
    expect(onRefresh).not.toHaveBeenCalled();
    expect(host.textContent?.includes('批量修改业务员 (')).toBe(false);
    expect(sessionStorage.getItem(companyBKey)).toBe(companyBPlan);
  });

  it('同城同名物业下拉可按地址区分，未勾选时阻断按该同名选项批量移交，勾选具体房源仍可移交', async () => {
    const COMM_1 = '11111111-0005-4000-8000-000000000101';
    const COMM_2 = '11111111-0005-4000-8000-000000000102';
    communitiesMock = [
      { id: COMM_1, cityId: 'city-sh', cityName: '上海市', areaName: '浦东', communityName: '金阳安置房', address: '东区1号' },
      { id: COMM_2, cityId: 'city-sh', cityName: '上海市', areaName: '浦东', communityName: '金阳安置房', address: '西区2号' },
    ];

    ({ container, root } = renderTab());
    await settle();
    await act(async () => buttonByText(container!, '展开').click());
    await settle(2);

    const propTrigger = container!.querySelector('button[aria-label="更多筛选物业地址"]') as HTMLButtonElement;
    await act(async () => propTrigger.click());
    await settle(2);

    const opt1 = document.body.querySelector(`[role="option"][data-value="${COMM_1}"]`) as HTMLButtonElement | null;
    const opt2 = document.body.querySelector(`[role="option"][data-value="${COMM_2}"]`) as HTMLButtonElement | null;
    expect(opt1?.textContent).toBe('金阳安置房（上海市 · 浦东 · 东区1号）');
    expect(opt2?.textContent).toBe('金阳安置房（上海市 · 浦东 · 西区2号）');

    await act(async () => opt1!.click());
    await settle(3);

    await act(async () => buttonByText(container!, '批量修改业务员').click());
    await settle(4);
    const batchForm = document.body.querySelector('form[aria-label="批量修改储备房源业务员"]') as HTMLFormElement;
    expect(batchForm.textContent?.includes('存在多个同名物业「金阳安置房」')).toBe(true);
    const confirmBtn = buttonByText(batchForm, '确认批量修改') as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);

    await act(async () => (batchForm.querySelector('button[aria-label="关闭批量修改业务员"]') as HTMLButtonElement).click());
    await settle(2);

    // 勾选具体房源后不再受同名筛选歧义阻断，也不透传 filters。
    const firstCheckbox = container!.querySelector('tbody input[type="checkbox"]') as HTMLInputElement;
    await act(async () => firstCheckbox.click());
    await settle(2);
    await act(async () => buttonByText(container!, '批量修改业务员').click());
    await settle(4);
    const selectedForm = document.body.querySelector('form[aria-label="批量修改储备房源业务员"]') as HTMLFormElement;
    const enabledBtn = buttonByText(selectedForm, '确认批量修改') as HTMLButtonElement;
    expect(enabledBtn.disabled).toBe(false);
    await act(async () => enabledBtn.click());
    await settle(6);

    const batchCall = apiRequest.mock.calls.find(
      ([url, opts]) => typeof url === 'string' && url.includes('batch-salesman') && opts?.method === 'POST',
    );
    expect(batchCall?.[1]?.body?.ids).toEqual([HOUSING_ID]);
    expect(batchCall?.[1]?.body?.filters).toBeUndefined();
  });

  it('响应缺少可核实 updatedIds 或成员与计数不一致时绝不猜测成功并保留待确认状态', async () => {
    const ID_A = '77771111-0001-4111-8111-111111111111';
    const ID_B = '77771111-0002-4111-8111-111111111111';
    const OUTSIDER_ID = '77771111-9999-4111-8111-111111111111';
    housingPageMock = {
      items: [
        { ...MASKED_ROW, id: ID_A, propertyAddress: '测试-勿用 A套' },
        { ...MASKED_ROW, id: ID_B, propertyAddress: '测试-勿用 B套' },
      ],
      total: 2,
    };
    filterSummaryMock = {
      items: [
        { id: ID_A, salesmanMemberId: MEMBER_ID, plateType: 'PRIVATE' },
        { id: ID_B, salesmanMemberId: MEMBER_ID, plateType: 'PRIVATE' },
      ],
      total: 2,
      plateTypeCounts: { PRIVATE: 2, PUBLIC: 0 },
      auditStatusCounts: { PENDING: 2, APPROVED: 0 },
    };

    let attempt = 0;
    apiRequest.mockImplementation(async (url: string, opts?: { method?: string }) => {
      if (opts?.method === 'POST' && url.endsWith('/filter-summary')) {
        return { data: { items: [{ id: ID_A }] } };
      }
      if (opts?.method === 'POST' && url.includes('batch-salesman')) {
        attempt += 1;
        if (attempt === 1) {
          // 缺 updatedIds，即使 updatedCount=1 也不能猜测把 A 标成成功、B 标成跳过。
          return { data: { updatedCount: 1 } };
        }
        if (attempt === 2) {
          // 返回批外 ID：绝不接受。
          return { data: { updatedCount: 1, updatedIds: [OUTSIDER_ID] } };
        }
        if (attempt === 3) {
          // 返回数量与 updatedIds 长度不一致：绝不接受。
          return { data: { updatedCount: 1, updatedIds: [ID_A, ID_B] } };
        }
        return { data: { updatedCount: 1, updatedIds: [ID_B] } };
      }
      return { data: [] };
    });

    const onNotice = vi.fn();
    ({ container, root } = renderTab({ onNotice }));
    await settle();

    const checkboxes = Array.from(container!.querySelectorAll('tbody input[type="checkbox"]')) as HTMLInputElement[];
    await act(async () => {
      checkboxes[0]!.click();
      checkboxes[1]!.click();
    });
    await settle(2);
    await act(async () => buttonByText(container!, '批量修改业务员').click());
    await settle(4);
    const batchForm = document.body.querySelector('form[aria-label="批量修改储备房源业务员"]') as HTMLFormElement;

    // 第 1 次缺 updatedIds -> 保留 2 条待确认，不猜测成功/跳过，保持原 operationId。
    await act(async () => buttonByText(batchForm, '确认批量修改').click());
    await settle(6);
    expect(onNotice).not.toHaveBeenCalled();
    expect(batchForm.textContent).toMatch(/缺少可核实的 updatedIds/);
    expect(batchForm.textContent).toMatch(/已成功转移\s*0\s*条/);
    expect(batchForm.textContent).toMatch(/已确认跳过\s*0\s*条/);
    expect(batchForm.textContent).toMatch(/待确认剩余\s*2\s*条/);
    expect(container!.textContent).toMatch(/批量修改业务员 \(2\)/);

    // 第 2 次返回批外 ID -> 同样保留待确认状态。
    await act(async () => buttonByText(batchForm, '确认批量修改').click());
    await settle(6);
    expect(batchForm.textContent).toMatch(/非法或重复的房源 ID/);
    expect(batchForm.textContent).toMatch(/待确认剩余\s*2\s*条/);

    // 第 3 次返回数量不一致 -> 同样保留待确认状态。
    await act(async () => buttonByText(batchForm, '确认批量修改').click());
    await settle(6);
    expect(batchForm.textContent).toMatch(/updatedIds 与 updatedCount 不一致/);
    expect(batchForm.textContent).toMatch(/待确认剩余\s*2\s*条/);

    // 第 4 次真实返回 updatedIds: [ID_B] -> 准确完成并保留跳过项 ID_A。
    await act(async () => buttonByText(batchForm, '确认批量修改').click());
    await settle(8);

    const calls = apiRequest.mock.calls.filter(
      ([url, opts]) => typeof url === 'string' && url.includes('batch-salesman') && opts?.method === 'POST',
    );
    expect(calls).toHaveLength(4);
    expect(calls[1]![1].body.operationId).toBe(calls[0]![1].body.operationId);
    expect(calls[2]![1].body.operationId).toBe(calls[0]![1].body.operationId);
    expect(calls[3]![1].body.operationId).toBe(calls[0]![1].body.operationId);
    expect(calls[3]![1].body.ids).toEqual([ID_A, ID_B]);
    expect(container!.textContent).toMatch(/批量修改业务员 \(1\)/);
    expect(onNotice).toHaveBeenCalledWith(
      '批量修改业务员完成：已转移 1 条，已确认跳过 1 条未移交储备房源（已保留勾选以便核对）',
    );
  });
});

describe('储备房源编辑的所属店面', () => {
  it('显示已有店面，禁用下拉，保存修改仍走不含 storeId 的 PATCH', async () => {
    sessionStorage.clear();
    housingPageMock = { items: [MASKED_ROW], total: 1 };
    filterSummaryMock = {
      items: [{ id: HOUSING_ID, salesmanMemberId: MEMBER_ID, plateType: 'PRIVATE' }],
      total: 1,
      plateTypeCounts: { PRIVATE: 1, PUBLIC: 0 },
      auditStatusCounts: { PENDING: 1, APPROVED: 0 },
    };
    communitiesMock = [];
    apiRequest.mockReset();
    apiRequest.mockImplementation(async (_url, opts) => ({ data: opts?.method === 'PATCH' ? MASKED_ROW : [] }));
    const { container, root } = renderTab();
    try {
      await act(async () => buttonByText(container, '更多').click());
      await act(async () => buttonByText(document.body, '编辑资料').click());

      const form = document.body.querySelector<HTMLFormElement>('form[aria-label="编辑储备房源"]')!;
      const store = form.querySelector<HTMLButtonElement>('button[aria-label="录入房源所属店面"]')!;
      expect(store.textContent).toContain(MASKED_ROW.storeName);
      expect(store.disabled).toBe(true);
      await act(async () => store.click());
      expect(store.getAttribute('aria-expanded')).toBe('false');

      expect(form.checkValidity()).toBe(true);
      await act(async () => buttonByText(form, '保存修改').click());
      const patchCall = apiRequest.mock.calls.find(
        ([url, opts]) => url === `/api/v1/crm/reserve-housings/${HOUSING_ID}` && opts?.method === 'PATCH',
      );
      expect(patchCall?.[1]?.body).toBeDefined();
      expect(patchCall?.[1]?.body).not.toHaveProperty('storeId');
    } finally {
      act(() => root.unmount());
      container.remove();
      sessionStorage.clear();
    }
  });
});

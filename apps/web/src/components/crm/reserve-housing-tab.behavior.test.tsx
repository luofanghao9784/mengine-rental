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
      return { data: [MASKED_ROW, APPROVED_ROW] };
    }
    if (key === 'crm-store-groups') {
      return { data: [] };
    }
    if (key === 'crm-communities') {
      return { data: [{ id: '11111111-0005-4000-8000-000000000001', communityName: '测试-勿用 小区' }] };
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
});

// @vitest-environment jsdom

import React, { act } from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  RESERVE_CUSTOMER_EXPORT_HEADERS,
  RESERVE_CUSTOMER_LAYOUT_ROOM_OPTIONS,
  RESERVE_CUSTOMER_PURPOSE_OPTIONS,
  RESERVE_CUSTOMER_SALUTATION_OPTIONS,
  RESERVE_CUSTOMER_SOURCE_ALL_LABEL,
  RESERVE_CUSTOMER_SOURCE_OPTIONS,
} from '@mengine/contracts';
import type { ReserveCustomerRow } from './crm-types';

const MEMBER_ID = '11111111-0004-4000-8000-000000000001';
const STORE_ID = '11111111-0002-4000-8000-000000000001';

const mockState = vi.hoisted(() => ({ customers: undefined as unknown[] | undefined }));

// 静态渲染不需要真实请求：react-query 与工作门店 hook 打桩，按 queryKey 区分客源列表与分组。
vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => ({
    data: queryKey[0] === 'reserve-customers' ? mockState.customers : undefined,
  }),
}));
vi.mock('@/lib/work-stores', () => ({
  useWorkStores: () => ({ data: [{ id: '11111111-0002-4000-8000-000000000001', storeName: '测试-勿用 示例门店A' }] }),
}));

import {
  RESERVE_CUSTOMER_CONTACT_TYPE_OPTIONS,
  RESERVE_CUSTOMER_RENT_SCOPE_OPTIONS,
  RESERVE_CUSTOMER_URGENCY_OPTIONS,
  RESERVE_CUSTOMER_COLUMN_LABELS,
  RESERVE_CUSTOMER_COLUMNS,
  RESERVE_CUSTOMER_EMPTY_TEXT,
  RESERVE_CUSTOMER_SCOPE_TABS,
  formatReserveCustomerRange,
  formatReserveCustomerRecordRange,
  reserveCustomerRentScopeLabel,
} from './reserve-customer-columns';
import { ReserveCustomerFormModal } from './reserve-customer-form-modal';
import {
  RESERVE_CUSTOMER_EXPORT_ENDPOINT,
  RESERVE_CUSTOMER_REQUIRED_FIELDS,
  RESERVE_CUSTOMER_SOURCE_FORM_DEFAULT,
  buildReserveCustomerQftCreateBody,
  buildReserveCustomerQftEditBody,
  buildReserveCustomerQftListQuery,
  createEmptyReserveCustomerQftForm,
  reserveCustomerRowToQftEditForm,
  validateReserveCustomerQftCreateForm,
  type ReserveCustomerQftFormValues,
} from './reserve-customer-requests';
import { ReserveCustomerTab } from './reserve-customer-tab';

const MEMBERS = [{ id: MEMBER_ID, displayName: '测试-勿用 张三' }];

function customerTab() {
  return (
    <ReserveCustomerTab
      tabButtons={<span>储备房源 / 储备客源 页签</span>}
      canBatchSalesman
      onOpenProtectSettings={vi.fn()}
      onOpenRankings={vi.fn()}
      onRefresh={async () => undefined}
      onNotice={vi.fn()}
      onError={vi.fn()}
      memberMap={new Map(MEMBERS.map((m) => [m.id, m.displayName]))}
      members={MEMBERS}
      profileCompanyId="11111111-1111-4111-8111-111111111111"
      profileDisplayName="测试-勿用 张三"
      profileMemberId={MEMBER_ID}
      protectRuleData={undefined}
    />
  );
}

function renderTab() {
  return renderToStaticMarkup(customerTab());
}

function headerTexts(html: string): string[] {
  const head = html.slice(html.indexOf('<thead'), html.indexOf('</thead>'));
  return Array.from(head.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g))
    .map((m) => m[1].replace(/<[^>]*>/g, '').trim())
    .filter(Boolean);
}

function renderForm(
  mode: 'create' | 'edit' = 'create',
  form = createEmptyReserveCustomerQftForm({ storeId: STORE_ID, salesmanMemberId: MEMBER_ID }),
  editBaselineRentScope?: ReserveCustomerQftFormValues['rentScope'],
) {
  return renderToStaticMarkup(
    <ReserveCustomerFormModal
      open
      mode={mode}
      form={form}
      editBaselineRentScope={editBaselineRentScope}
      onFormChange={vi.fn()}
      stores={[{ id: STORE_ID, storeName: '测试-勿用 示例门店A' }]}
      groups={[{ id: '11111111-0003-4000-8000-000000000001', groupName: '测试-勿用 分组A' }]}
      members={MEMBERS}
      onSubmit={vi.fn()}
      onClose={vi.fn()}
    />,
  );
}

const SAMPLE_ROW: ReserveCustomerRow = {
  id: '33333333-0000-4000-8000-000000000001',
  storeId: STORE_ID,
  storeName: '测试-勿用 示例门店A',
  groupId: null,
  demandKind: 'RENT',
  contactType: 'WECHAT',
  dataSource: '58同城',
  createdByMemberId: MEMBER_ID,
  createdByName: '测试-勿用 录入员',
  clientSurname: '测试-勿用 王',
  salutation: '先生',
  phoneMasked: '138****0000',
  seekRentAddress: '测试-勿用 张江',
  businessType: 'WHOLE',
  rentScope: 'WHOLE',
  layoutRooms: '2室',
  purposeCode: '自住',
  sourceChannelCode: '58同城',
  minArea: '30.00',
  maxArea: '60.00',
  minMoney: '1000.00',
  maxMoney: '2000.00',
  urgencyLevel: 'HIGH',
  clientState: 'FOLLOWING',
  publicOrPrivate: 1,
  salesmanMemberId: MEMBER_ID,
  salesmanName: '测试-勿用 张三',
  followUpAt: '2026-11-28T08:00:00.000Z',
  followUpCount: 2,
  followUpLogs: [],
  createdAt: '2026-11-28T08:00:00.000Z',
};

const LEGACY_ROW: ReserveCustomerRow = {
  ...SAMPLE_ROW,
  id: '33333333-0000-4000-8000-000000000099',
  businessType: 'CENTRALIZED',
  demandTypeCode: 'join_demand',
  rentScope: 'CENTRALIZED',
  layoutRooms: null,
  rentTypeLabel: '集中（旧口径）',
  layoutLabel: '合租求租（旧口径）',
  sourceChannelCode: 'mini_program',
  sourceChannelLabel: '微信小程序',
  purposeCode: 'lease_self_occupation',
  purposeLabel: '自住',
};

describe('储备客源列：列头与顺序', () => {
  it('16 个数据列按全房通截图顺序排列，最后是其他操作，共 17 列', () => {
    expect(RESERVE_CUSTOMER_COLUMN_LABELS).toEqual([
      '店面',
      '客户姓氏',
      '求租位置',
      '求租类型',
      '需求户型',
      '面积区间（m²）',
      '价格区间（元）',
      '客户来源',
      '用途',
      '业务员',
      '着急程度',
      '跟进',
      '客户状态',
      '数据来源',
      '录入人员',
      '登记时间',
      '其他操作',
    ]);
    expect(RESERVE_CUSTOMER_COLUMNS).toHaveLength(17);
  });

  it('不含被作废的「客户类型」「看房程度」两列', () => {
    expect(RESERVE_CUSTOMER_COLUMN_LABELS).not.toContain('客户类型');
    expect(RESERVE_CUSTOMER_COLUMN_LABELS).not.toContain('看房程度');
  });

  it('导出列头是列表列去掉「其他操作」', () => {
    expect([...RESERVE_CUSTOMER_EXPORT_HEADERS]).toEqual(RESERVE_CUSTOMER_COLUMN_LABELS.slice(0, -1));
  });

  it('空态文案是「列表中无数据存在！」原文', () => {
    expect(RESERVE_CUSTOMER_EMPTY_TEXT).toBe('列表中无数据存在！');
  });

  it('区间格式与导出一致，两端都空返回 null', () => {
    expect(formatReserveCustomerRange('1000.00', '2000.00')).toBe('1000.00-2000.00');
    expect(formatReserveCustomerRange('30.00', null)).toBe('30.00-');
    expect(formatReserveCustomerRange(null, null)).toBeNull();
  });

  it('求租类型：整租 / 合租 / 不限，未知值折成不限', () => {
    expect(reserveCustomerRentScopeLabel('WHOLE')).toBe('整租');
    expect(reserveCustomerRentScopeLabel('JOINT')).toBe('合租');
    expect(reserveCustomerRentScopeLabel('ANY')).toBe('不限');
    expect(reserveCustomerRentScopeLabel(null)).toBe('不限');
  });

  it('分页右侧「显示 x 到 y 条记录」，空列表是 0 到 0', () => {
    expect(formatReserveCustomerRecordRange(1, 20, 0)).toBe('显示 0 到 0 条记录');
    expect(formatReserveCustomerRecordRange(1, 20, 45)).toBe('显示 1 到 20 条记录');
    expect(formatReserveCustomerRecordRange(3, 20, 45)).toBe('显示 41 到 45 条记录');
  });
});

describe('储备客源 tab 静态渲染', () => {
  it('三个页签、三个右上工具、导出客源绿色按钮、录入求租', () => {
    mockState.customers = [];
    const html = renderTab();
    expect(RESERVE_CUSTOMER_SCOPE_TABS.map((t) => t.label)).toEqual(['求租', '求购', '我的客源']);
    for (const label of ['求租', '求购', '我的客源']) {
      expect(html).toContain(`>${label}</button>`);
    }
    for (const tool of ['偏好设置', '列表自定义', '使用说明', '录入求租', '导出客源', '搜索', '更多']) {
      expect(html).toContain(tool);
    }
    expect(html).toMatch(/bg-\[#1f9d6b\][^>]*>[\s\S]*?导出客源/);
    for (const filterLabel of ['店面：', '租赁用途：', '客户状态：', '客户姓氏：']) {
      expect(html).toContain(filterLabel);
    }
  });

  it('列头顺序（含复选框列之外）与 17 列一致，且不含客户类型 / 看房程度', () => {
    mockState.customers = [];
    const headers = headerTexts(renderTab());
    expect(headers).toEqual(RESERVE_CUSTOMER_COLUMN_LABELS);
    expect(headers).not.toContain('客户类型');
    expect(headers).not.toContain('看房程度');
  });

  it('空列表显示原文空态与「显示 0 到 0 条记录」', () => {
    mockState.customers = [];
    const html = renderTab();
    expect(html).toContain('列表中无数据存在！');
    expect(html).toContain('显示 0 到 0 条记录');
  });

  it('有数据时按列渲染区间、用途、数据来源、录入人员，不出现电话明文列', () => {
    mockState.customers = [SAMPLE_ROW];
    const html = renderTab();
    expect(html).toContain('测试-勿用 王');
    expect(html).toContain('整租');
    expect(html).toContain('2室');
    expect(html).toContain('30.00-60.00');
    expect(html).toContain('1000.00-2000.00');
    expect(html).toContain('自住');
    expect(html).toContain('测试-勿用 张三');
    expect(html).toContain('着急');
    expect(html).toContain('2 次');
    expect(html).toContain('58同城');
    expect(html).toContain('测试-勿用 录入员');
    expect(html).toContain('2026-11-28');
    expect(html).toContain('显示 1 到 1 条记录');
    expect(html).not.toContain('138****0000');
    expect(html).not.toContain('列表中无数据存在！');
  });

  it('历史行无录入人员时显示「-」，无数据来源时显示「手动录入」', () => {
    mockState.customers = [{ ...SAMPLE_ROW, createdByName: null, createdByMemberId: null, dataSource: null }];
    const html = renderTab();
    expect(html).toContain('>-</td>');
    expect(html).toContain('手动录入');
  });

  it('求购 tab 的录入按钮禁用并标待采集；求租 tab 可点', () => {
    const source = readFileSync(path.join(__dirname, 'reserve-customer-tab.tsx'), 'utf8');
    expect(source).toContain("disabled={scopeTab === 'BUY'}");
    expect(source).toContain('RESERVE_CUSTOMER_BUY_CREATE_PENDING');
    mockState.customers = [];
    expect(renderTab()).not.toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]{0,200}录入求租/);
  });
});

describe('储备客源请求', () => {
  it('列表查询串：求租 / 求购走 demandKind，我的客源走 onlyMine', () => {
    const base = { storeId: '', groupId: '', purposeCode: '', clientState: '', clientSurname: '' };
    expect(buildReserveCustomerQftListQuery({ ...base, scopeTab: 'RENT' })).toBe('pageSize=100&demandKind=RENT');
    expect(buildReserveCustomerQftListQuery({ ...base, scopeTab: 'BUY' })).toBe('pageSize=100&demandKind=BUY');
    expect(buildReserveCustomerQftListQuery({ ...base, scopeTab: 'MINE' })).toBe('pageSize=100&onlyMine=true');
  });

  it('列表查询串带齐筛选并去掉姓氏首尾空格', () => {
    const query = buildReserveCustomerQftListQuery({
      scopeTab: 'RENT',
      storeId: STORE_ID,
      groupId: '11111111-0003-4000-8000-000000000001',
      purposeCode: '自住',
      clientState: 'FOLLOWING',
      clientSurname: ' 王 ',
    });
    const params = new URLSearchParams(query);
    expect(params.get('storeId')).toBe(STORE_ID);
    expect(params.get('groupId')).toBe('11111111-0003-4000-8000-000000000001');
    expect(params.get('purposeCode')).toBe('自住');
    expect(params.get('clientState')).toBe('FOLLOWING');
    expect(params.get('clientSurname')).toBe('王');
    expect(params.has('phone')).toBe(false);
  });

  it('导出接口路径固定', () => {
    expect(RESERVE_CUSTOMER_EXPORT_ENDPOINT).toBe('/api/v1/crm/reserve-customers/export');
  });

  it('录入请求体：求租、整租映射字段与金额规整', () => {
    const form = {
      ...createEmptyReserveCustomerQftForm({ storeId: STORE_ID, salesmanMemberId: MEMBER_ID }),
      clientSurname: ' 王 ',
      phone: ' 13900000001 ',
      seekRentAddress: ' 张江 ',
      layoutRooms: '2室',
      purposeCode: '自住',
      minArea: '30',
      maxArea: '60',
      minMoney: '1000',
      maxMoney: '2000',
    };
    expect(buildReserveCustomerQftCreateBody(form)).toEqual({
      demandKind: 'RENT',
      storeId: STORE_ID,
      groupId: null,
      salesmanMemberId: MEMBER_ID,
      sourceChannelCode: null,
      clientSurname: '王',
      salutation: '先生',
      contactType: 'PHONE',
      phone: '13900000001',
      minArea: '30',
      maxArea: '60',
      rentScope: 'WHOLE',
      layoutRooms: '2室',
      purposeCode: '自住',
      minMoney: '1000.00',
      maxMoney: '2000.00',
      seekRentAddress: '张江',
      urgencyLevel: 'MEDIUM',
      publicOrPrivate: 1,
    });
  });

  it('必填校验覆盖星号字段，缺哪项提示哪项', () => {
    expect(RESERVE_CUSTOMER_REQUIRED_FIELDS.map((f) => f.label)).toEqual([
      '店面',
      '业务员',
      '客户姓氏',
      '电话号码',
      '求租类型',
      '需求户型',
      '价格',
      '求租位置',
    ]);
    const empty = createEmptyReserveCustomerQftForm({ storeId: STORE_ID, salesmanMemberId: MEMBER_ID });
    expect(validateReserveCustomerQftCreateForm(empty)).toBe('请填写客户姓氏');
    const filled = {
      ...empty,
      clientSurname: '王',
      phone: '13900000001',
      layoutRooms: '2室',
      minMoney: '1000',
      maxMoney: '2000',
      seekRentAddress: '张江',
    };
    expect(validateReserveCustomerQftCreateForm(filled)).toBeNull();
    expect(validateReserveCustomerQftCreateForm({ ...filled, maxMoney: '' })).toBe('请填写价格');
  });

  it('编辑回显电话为空，未改字段时不提交；改电话才带 phone 键', () => {
    const baseline = reserveCustomerRowToQftEditForm(SAMPLE_ROW);
    expect(baseline.phone).toBe('');
    expect(baseline.minArea).toBe('30.00');
    expect(baseline.layoutRooms).toBe('2室');
    expect(buildReserveCustomerQftEditBody(baseline, baseline)).toEqual({});
    expect(buildReserveCustomerQftEditBody({ ...baseline, phone: '13900000009' }, baseline)).toMatchObject({
      phone: '13900000009',
    });
  });

  it('B1 旧口径集中+join_demand 只改着急程度时不提交 rentScope/layoutRooms/purposeCode', () => {
    const baseline = reserveCustomerRowToQftEditForm(LEGACY_ROW);
    expect(baseline.rentScope).toBe('CENTRALIZED');
    expect(baseline.layoutRooms).toBe('合租求租（旧口径）');
    expect(baseline.purposeCode).toBe('lease_self_occupation');
    const body = buildReserveCustomerQftEditBody({ ...baseline, urgencyLevel: 'LOW' }, baseline);
    expect(body).toEqual({ urgencyLevel: 'LOW' });
  });

  it('B5 用途 null / 未知旧码只改着急程度时请求体不含 purposeCode', () => {
    const nullPurpose = reserveCustomerRowToQftEditForm({ ...SAMPLE_ROW, purposeCode: null, purposeLabel: '' });
    expect(nullPurpose.purposeCode).toBe('');
    expect(
      buildReserveCustomerQftEditBody({ ...nullPurpose, urgencyLevel: 'LOW' }, nullPurpose),
    ).toEqual({ urgencyLevel: 'LOW' });

    const unknownPurpose = reserveCustomerRowToQftEditForm({
      ...SAMPLE_ROW,
      purposeCode: 'lease_xyz',
      purposeLabel: '待采集',
    });
    expect(unknownPurpose.purposeCode).toBe('lease_xyz');
    expect(
      buildReserveCustomerQftEditBody({ ...unknownPurpose, urgencyLevel: 'MEDIUM' }, unknownPurpose),
    ).toEqual({ urgencyLevel: 'MEDIUM' });
  });

  it('编辑改客户来源时 diff 提交 sourceChannelCode', () => {
    const baseline = reserveCustomerRowToQftEditForm({ ...SAMPLE_ROW, sourceChannelCode: null });
    expect(baseline.sourceChannelCode).toBe(RESERVE_CUSTOMER_SOURCE_FORM_DEFAULT);
    expect(
      buildReserveCustomerQftEditBody({ ...baseline, sourceChannelCode: '58同城' }, baseline),
    ).toEqual({ sourceChannelCode: '58同城' });
  });

  it('B6 旧口径主动改户型或求租类型为不限时请求体包含 layoutRooms / rentScope', () => {
    const baseline = reserveCustomerRowToQftEditForm(LEGACY_ROW);
    expect(buildReserveCustomerQftEditBody({ ...baseline, layoutRooms: '2室' }, baseline)).toEqual({
      layoutRooms: '2室',
    });
    expect(buildReserveCustomerQftEditBody({ ...baseline, rentScope: 'ANY' }, baseline)).toEqual({ rentScope: 'ANY' });
  });

  it('N14 编辑金额 diff 不按 Number 四舍五入，超精度原样进入 PATCH', () => {
    const baseline = reserveCustomerRowToQftEditForm(SAMPLE_ROW);
    expect(buildReserveCustomerQftEditBody({ ...baseline, maxMoney: '2000.555' }, baseline)).toEqual({
      maxMoney: '2000.555',
    });
  });

  it('B1 列表展示集中旧口径与旧户型文案，不折成「不限」', () => {
    mockState.customers = [LEGACY_ROW];
    const html = renderTab();
    expect(html).toContain('集中（旧口径）');
    expect(html).toContain('合租求租（旧口径）');
    expect(html).not.toContain('>不限<');
  });
});

describe('录入求租弹窗', () => {
  it('B2 客户来源默认「全部」、租赁用途默认「自住」', () => {
    const empty = createEmptyReserveCustomerQftForm({ storeId: STORE_ID, salesmanMemberId: MEMBER_ID });
    expect(empty.sourceChannelCode).toBe(RESERVE_CUSTOMER_SOURCE_ALL_LABEL);
    expect(empty.purposeCode).toBe('自住');
    const html = renderForm('create');
    expect(html).toContain('>全部<');
    expect(html).toContain('>自住<');
  });

  it('包含 raw2 的字段与保存 / 关闭按钮', () => {
    const html = renderForm('create');
    for (const label of [
      '店面',
      '业务员',
      '客户来源',
      '客户姓氏',
      '电话号码',
      '需求面积',
      '求租类型',
      '需求户型',
      '租赁用途',
      '价格',
      '着急程度',
      '求租位置',
    ]) {
      expect(html).toContain(label);
    }
    for (const ariaLabel of [
      '录入求租店面',
      '录入求租分组',
      '业务员',
      '客户来源',
      '客户姓氏',
      '称呼',
      '联系方式类型',
      '电话号码',
      '需求面积下限',
      '需求面积上限',
      '求租类型',
      '需求户型',
      '租赁用途',
      '价格下限',
      '价格上限',
      '着急程度',
      '求租位置',
    ]) {
      expect(html).toContain(`aria-label="${ariaLabel}"`);
    }
    expect(html).toContain('>保存</button>');
    expect(html).toContain('>关闭</button>');
    expect(html).toContain('录入求租');
  });

  it('下拉选项取自 raw2:37 原文', () => {
    expect([...RESERVE_CUSTOMER_SOURCE_OPTIONS]).toEqual([
      '58同城',
      '闲鱼',
      '网上联系',
      '中介介绍',
      '物业或保安介绍',
      '朋友或熟人介绍',
      '自己主动上门',
      '其他租客转介绍',
      '看到我们广告',
      '公众号',
      '小程序',
    ]);
    expect([...RESERVE_CUSTOMER_SALUTATION_OPTIONS]).toEqual(['先生', '小姐', '大哥', '女士', '叔叔', '阿姨', '爷爷', '奶奶']);
    expect([...RESERVE_CUSTOMER_LAYOUT_ROOM_OPTIONS]).toEqual(['1室', '2室', '3室', '4室', '5室', '6室', '7室以上']);
    expect([...RESERVE_CUSTOMER_PURPOSE_OPTIONS]).toEqual(['自住', '办公', '宿舍', '库房', '开麻将馆', '开饭店']);
    expect(RESERVE_CUSTOMER_CONTACT_TYPE_OPTIONS.map((o) => o.label)).toEqual(['电话', '微信', 'QQ']);
    expect(RESERVE_CUSTOMER_RENT_SCOPE_OPTIONS.map((o) => o.label)).toEqual(['整租', '合租', '不限']);
    expect(RESERVE_CUSTOMER_URGENCY_OPTIONS.map((o) => o.label)).toEqual(['着急', '一般', '不着急']);
  });

  it('集中旧口径 baseline 编辑时保留「集中（旧口径）」求租选项', () => {
    const baseline = reserveCustomerRowToQftEditForm(LEGACY_ROW);
    const html = renderForm('edit', baseline, baseline.rentScope);
    expect(html).toContain('集中（旧口径）');
  });

  it('整租 baseline、表单值为 CENTRALIZED 时不出现「集中（旧口径）」', () => {
    const baseline = reserveCustomerRowToQftEditForm(SAMPLE_ROW);
    const html = renderForm('edit', { ...baseline, rentScope: 'CENTRALIZED' }, baseline.rentScope);
    expect(html).not.toContain('集中（旧口径）');
  });

  it('从 tab 编辑旧集中客源，切换到整租后仍可选回「集中（旧口径）」', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const previousCustomers = mockState.customers;
    mockState.customers = [LEGACY_ROW];
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);

    try {
      act(() => root.render(customerTab()));
      act(() => container.querySelector<HTMLButtonElement>('tbody .mw-qft-btn-more')!.click());
      const editButton = [...container.querySelectorAll('button')].find((button) => button.textContent?.trim() === '编辑资料');
      act(() => editButton!.click());

      const rentScope = container.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="求租类型"]')!;
      expect(rentScope.textContent?.trim()).toBe('集中（旧口径）');
      act(() => rentScope.click());
      const listboxId = rentScope.getAttribute('aria-controls')!;
      const whole = [...document.getElementById(listboxId)!.querySelectorAll<HTMLButtonElement>('[role="option"]')]
        .find((option) => option.textContent?.trim() === '整租');
      act(() => whole!.click());
      expect(rentScope.textContent?.trim()).toBe('整租');

      act(() => rentScope.click());
      const options = [...document.getElementById(listboxId)!.querySelectorAll('[role="option"]')];
      expect(options.map((option) => option.textContent?.trim())).toContain('集中（旧口径）');
    } finally {
      act(() => root.unmount());
      container.remove();
      mockState.customers = previousCustomers;
      vi.unstubAllGlobals();
    }
  });

  it('编辑模式不出现店面 / 业务员 / 客户来源，电话留空占位提示不修改', () => {
    const html = renderForm('edit');
    expect(html).toContain('编辑储备客源');
    expect(html).not.toContain('录入求租店面');
    expect(html).not.toContain('aria-label="业务员"');
    expect(html).toContain('留空表示不修改');
  });
});

// @vitest-environment jsdom

import React, { act } from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  RESERVE_CUSTOMER_BUY_LAYOUT_ROOM_OPTIONS,
  RESERVE_CUSTOMER_DECORATION_DEMAND_OPTIONS,
  RESERVE_CUSTOMER_EXPORT_COUNT_HEADER,
  RESERVE_CUSTOMER_EXPORT_HEADERS,
  RESERVE_CUSTOMER_EXPORT_TRUNCATED_HEADER,
  RESERVE_CUSTOMER_LAYOUT_ROOM_OPTIONS,
  RESERVE_CUSTOMER_PAYMENT_METHOD_OPTIONS,
  RESERVE_CUSTOMER_PURPOSE_OPTIONS,
  RESERVE_CUSTOMER_SALUTATION_OPTIONS,
  RESERVE_CUSTOMER_SOURCE_ALL_LABEL,
  RESERVE_CUSTOMER_SOURCE_OPTIONS,
  formatReserveCustomerShanghaiDate,
  formatReserveCustomerShanghaiDateTime,
} from '@mengine/contracts';
import type { CrmMemberOption } from './crm-member-options';
import type { ReserveCustomerRow } from './crm-types';
import { EMPTY_RESERVE_CUSTOMER_MORE_FILTERS } from './reserve-customer-more-filters';

const MEMBER_ID = '11111111-0004-4000-8000-000000000001';
const STORE_ID = '11111111-0002-4000-8000-000000000001';

const mockState = vi.hoisted(() => ({
  customers: undefined as ReserveCustomerRow[] | undefined,
  listQuery: '',
}));
const apiMock = vi.hoisted(() => ({
  requests: [] as Array<{ path: string; method?: string; body?: unknown }>,
  downloads: [] as string[],
  exportCount: '0',
  exportTruncated: 'false',
}));

// 静态渲染不需要真实请求：react-query 与工作门店 hook 打桩，按 queryKey 区分客源列表与分组。
vi.mock('@tanstack/react-query', async () => {
  const { EMPTY_RESERVE_CUSTOMER_MORE_FILTERS, applyReserveCustomerMoreFilters } =
    await vi.importActual<typeof import('./reserve-customer-more-filters')>('./reserve-customer-more-filters');
  return {
    useQuery: ({ queryKey }: { queryKey: unknown[] }) => {
      if (queryKey[0] === 'reserve-customer-transfer-candidates') return { data: ['cross-store-agent'] };
      if (queryKey[0] !== 'reserve-customers' || !mockState.customers) return { data: undefined };
      if (queryKey[2] === 'batch') return { data: mockState.customers.slice(0, 100) };
      mockState.listQuery = String(queryKey[2]);
      const query = new URLSearchParams(mockState.listQuery);
      const rows = applyReserveCustomerMoreFilters(mockState.customers, {
        ...EMPTY_RESERVE_CUSTOMER_MORE_FILTERS,
        ...Object.fromEntries(query),
      });
      const pageSize = Number(query.get('pageSize'));
      const start = (Number(query.get('page')) - 1) * pageSize;
      return {
        data: {
          rows: rows.slice(start, start + pageSize),
          total: rows.length,
          summary: {
            privateCount: rows.filter((row) => row.publicOrPrivate === 1).length,
            publicCount: rows.filter((row) => row.publicOrPrivate !== 1).length,
            urgentCount: rows.filter((row) => row.urgencyLevel === 'HIGH').length,
            bookedCount: rows.filter((row) => row.clientState === 'BOOKED').length,
          },
        },
      };
    },
  };
});
vi.mock('@/lib/work-stores', () => ({
  useWorkStores: () => ({ data: [{ id: '11111111-0002-4000-8000-000000000001', storeName: '测试-勿用 示例门店A' }] }),
}));
vi.mock('@/lib/api', () => ({
  apiRequest: async (path: string, options: { method?: string; body?: unknown } = {}) => {
    apiMock.requests.push({ path, method: options.method, body: options.body });
    return { success: true, data: undefined };
  },
  apiDownloadFile: async (path: string, filename: string, onDownloaded?: (headers: Headers) => void) => {
    apiMock.downloads.push(path);
    onDownloaded?.(new Headers({
      [RESERVE_CUSTOMER_EXPORT_COUNT_HEADER]: apiMock.exportCount,
      [RESERVE_CUSTOMER_EXPORT_TRUNCATED_HEADER]: apiMock.exportTruncated,
    }));
    return filename;
  },
}));

import {
  RESERVE_CUSTOMER_BUY_AREA_FILTER_OPTIONS,
  RESERVE_CUSTOMER_BUY_COLUMN_LABELS,
  RESERVE_CUSTOMER_BUY_DECORATION_FILTER_OPTIONS,
  RESERVE_CUSTOMER_BUY_LAYOUT_FILTER_OPTIONS,
  RESERVE_CUSTOMER_BUY_PRICE_FILTER_OPTIONS,
  RESERVE_CUSTOMER_BUY_STATE_FILTER_OPTIONS,
  RESERVE_CUSTOMER_CONTACT_FILTER_OPTIONS,
  RESERVE_CUSTOMER_CONTACT_TYPE_OPTIONS,
  RESERVE_CUSTOMER_DATA_SOURCE_PENDING,
  RESERVE_CUSTOMER_FOLLOW_UP_CYCLE_OPTIONS,
  RESERVE_CUSTOMER_MINE_COLUMN_LABELS,
  RESERVE_CUSTOMER_MINE_PRICE_FILTER_OPTIONS,
  RESERVE_CUSTOMER_RENT_DECORATION_FILTER_OPTIONS,
  RESERVE_CUSTOMER_RENT_LAYOUT_FILTER_PENDING,
  RESERVE_CUSTOMER_RENT_PRICE_FILTER_OPTIONS,
  RESERVE_CUSTOMER_RENT_SCOPE_OPTIONS,
  RESERVE_CUSTOMER_RENT_STATE_OPTIONS,
  RESERVE_CUSTOMER_SALUTATION_LABELS,
  RESERVE_CUSTOMER_URGENCY_OPTIONS,
  RESERVE_CUSTOMER_COLUMN_LABELS,
  RESERVE_CUSTOMER_COLUMNS,
  RESERVE_CUSTOMER_EMPTY_TEXT,
  RESERVE_CUSTOMER_SCOPE_TABS,
  formatReserveCustomerRange,
  formatReserveCustomerMoneyRange,
  formatReserveCustomerRecordRange,
  reserveCustomerRentScopeLabel,
} from './reserve-customer-columns';
import { ReserveCustomerFormModal } from './reserve-customer-form-modal';
import {
  RESERVE_CUSTOMER_BUY_REQUIRED_FIELDS,
  RESERVE_CUSTOMER_EXPORT_ENDPOINT,
  RESERVE_CUSTOMER_REQUIRED_FIELDS,
  RESERVE_CUSTOMER_SOURCE_FORM_DEFAULT,
  buildReserveCustomerBuyCreateBody,
  buildReserveCustomerQftCreateBody,
  buildReserveCustomerQftEditBody,
  buildReserveCustomerExportQuery,
  buildReserveCustomerQftListQuery,
  createEmptyReserveCustomerBuyQftForm,
  createEmptyReserveCustomerQftForm,
  reserveCustomerRowToQftEditForm,
  validateReserveCustomerBuyCreateForm,
  validateReserveCustomerQftCreateForm,
  type ReserveCustomerQftFormValues,
} from './reserve-customer-requests';
import { ReserveCustomerTab } from './reserve-customer-tab';

const MEMBERS = [{ id: MEMBER_ID, displayName: '测试-勿用 张三' }];

function customerTab(members: CrmMemberOption[] = MEMBERS, onNotice = vi.fn()) {
  return (
    <ReserveCustomerTab
      orgTree={[{
        nodeType: 'CITY', id: 'city', label: '上海', children: [
          { nodeType: 'STORE', id: STORE_ID, label: '本店', children: [
            { nodeType: 'GROUP', id: 'own-group', label: '本店分组' },
          ] },
          { nodeType: 'STORE', id: 'other-store', label: '他店', children: [
            { nodeType: 'GROUP', id: 'other-group', label: '他店分组' },
          ] },
        ],
      }]}
      tabButtons={<span>储备房源 / 储备客源 页签</span>}
      canBatchSalesman
      onOpenProtectSettings={vi.fn()}
      onOpenRankings={vi.fn()}
      onRefresh={async () => undefined}
      onNotice={onNotice}
      onError={vi.fn()}
      memberMap={new Map(members.map((m) => [m.id, m.displayName]))}
      members={members}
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

function renderBuyForm(form = createEmptyReserveCustomerBuyQftForm({ storeId: STORE_ID, salesmanMemberId: MEMBER_ID })) {
  return renderForm('create', form);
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

const BUY_ROW: ReserveCustomerRow = {
  ...SAMPLE_ROW,
  id: '33333333-0000-4000-8000-000000000002',
  demandKind: 'BUY',
  clientSurname: '测试-勿用 李',
  seekRentAddress: '测试-勿用 求购商圈',
  layoutRooms: '2室1厅',
  layoutLabel: '2室1厅',
  buyHouseType: '高层',
  buyHouseTypeLabel: '高层',
  paymentMethod: '按揭',
  purposeCode: '投资',
  purposeLabel: '投资',
  sourceChannelCode: '闲鱼',
  minArea: '60.00',
  maxArea: '100.00',
  minMoney: '100.00',
  maxMoney: '150.00',
  clientState: 'NOT_BOUGHT',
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
      '面积区间（㎡）',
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

  it('求购 17 列按 batch-E 原文顺序：含求购房型 / 付款方式，无求租类型 / 数据来源', () => {
    expect(RESERVE_CUSTOMER_BUY_COLUMN_LABELS).toEqual([
      '店面',
      '客户姓氏',
      '求购位置',
      '需求户型',
      '求购房型',
      '面积区间（㎡）',
      '价格区间（万元）',
      '客户来源',
      '用途',
      '业务员',
      '着急程度',
      '付款方式',
      '跟进',
      '客户状态',
      '录入人员',
      '登记时间',
      '其他操作',
    ]);
    expect(RESERVE_CUSTOMER_BUY_COLUMN_LABELS.includes('求租类型')).toBe(false);
    expect(RESERVE_CUSTOMER_BUY_COLUMN_LABELS.includes('数据来源')).toBe(false);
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

  it('登记时间按北京时间显示：UTC 16:30 显示为次日 00:30，不写成前一天', () => {
    expect(formatReserveCustomerShanghaiDate('2026-11-29T16:30:00.000Z')).toBe('2026-11-30');
    expect(formatReserveCustomerShanghaiDateTime('2026-11-29T16:30:00.000Z')).toBe('2026-11-30 00:30');
    mockState.customers = [{ ...SAMPLE_ROW, createdAt: '2026-11-29T16:30:00.000Z' }];
    const html = renderTab();
    expect(html).toContain('2026-11-30 00:30');
    expect(html).not.toContain('2026-11-29 16:30');
  });

  it('历史行无录入人员时显示「-」，无数据来源时显示「手动录入」', () => {
    mockState.customers = [{ ...SAMPLE_ROW, createdByName: null, createdByMemberId: null, dataSource: null }];
    const html = renderTab();
    expect(html).toContain('>-</td>');
    expect(html).toContain('手动录入');
  });

  it('录入按钮随 tab 切换文案：求租为「录入求租」、求购为「录入求购」，均不再禁用', () => {
    const source = readFileSync(path.join(__dirname, 'reserve-customer-tab.tsx'), 'utf8');
    expect(source).toContain("buyTab ? '录入求购' : '录入求租'");
    expect(source.includes('RESERVE_CUSTOMER_BUY_CREATE_PENDING')).toBe(false);
    mockState.customers = [];
    expect(renderTab()).toContain('录入求租');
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
      decorationDemand: null,
      remark: null,
      publicOrPrivate: 1,
    });
  });

  it('录入求购请求体：demandKind BUY、房型 / 户型 / 付款方式 / 万元金额原样进 PATCH', () => {
    const form = {
      ...createEmptyReserveCustomerBuyQftForm({ storeId: STORE_ID, salesmanMemberId: MEMBER_ID }),
      clientSurname: ' 李 ',
      phone: ' 13900000002 ',
      seekRentAddress: ' 求购商圈 ',
      layoutRooms: '2室1厅',
      buyHouseType: '高层',
      purposeCode: '投资',
      paymentMethod: '按揭',
      decorationDemand: '精装房',
      remark: '限制300字以内说明',
      minArea: '60',
      maxArea: '100',
      minMoney: '100',
      maxMoney: '150',
      sourceChannelCode: '闲鱼',
    };
    expect(buildReserveCustomerBuyCreateBody(form)).toEqual({
      demandKind: 'BUY',
      storeId: STORE_ID,
      groupId: null,
      salesmanMemberId: MEMBER_ID,
      sourceChannelCode: '闲鱼',
      clientSurname: '李',
      salutation: '先生',
      contactType: 'PHONE',
      phone: '13900000002',
      minArea: '60',
      maxArea: '100',
      layoutRooms: '2室1厅',
      buyHouseType: '高层',
      purposeCode: '投资',
      paymentMethod: '按揭',
      decorationDemand: '精装房',
      remark: '限制300字以内说明',
      minMoney: '100.00',
      maxMoney: '150.00',
      seekRentAddress: '求购商圈',
      urgencyLevel: 'MEDIUM',
      publicOrPrivate: 1,
    });
  });

  it('求购必填：客户来源 / 求购房型 / 需求户型 / 价格等缺失逐项提示', () => {
    expect(RESERVE_CUSTOMER_BUY_REQUIRED_FIELDS.map((f) => f.label)).toEqual([
      '店面',
      '业务员',
      '客户姓氏',
      '联系电话',
      '客户来源',
      '求购房型',
      '需求户型',
      '求购位置',
      '价格',
    ]);
    const empty = createEmptyReserveCustomerBuyQftForm({ storeId: STORE_ID, salesmanMemberId: MEMBER_ID });
    expect(validateReserveCustomerBuyCreateForm(empty)).toBe('请填写客户姓氏');
    const filled = {
      ...empty,
      clientSurname: '李',
      phone: '13900000002',
      sourceChannelCode: '闲鱼',
      buyHouseType: '高层',
      layoutRooms: '2室1厅',
      seekRentAddress: '求购商圈',
      minMoney: '100',
      maxMoney: '150',
    };
    expect(validateReserveCustomerBuyCreateForm(filled)).toBeNull();
    expect(validateReserveCustomerBuyCreateForm({ ...filled, buyHouseType: '' })).toBe('请填写求购房型');
    expect(validateReserveCustomerBuyCreateForm({ ...filled, sourceChannelCode: '' })).toBe('请填写客户来源');
    expect(validateReserveCustomerBuyCreateForm({ ...filled, layoutRooms: '' })).toBe('请填写需求户型');
  });

  it('求购必填与服务端同一空白口径：单个零宽空格逐项提示且不通过', () => {
    const empty = createEmptyReserveCustomerBuyQftForm({ storeId: STORE_ID, salesmanMemberId: MEMBER_ID });
    const filled = {
      ...empty,
      clientSurname: '李',
      phone: '13900000002',
      sourceChannelCode: '闲鱼',
      buyHouseType: '高层',
      layoutRooms: '2室1厅',
      seekRentAddress: '求购商圈',
      minMoney: '100',
      maxMoney: '150',
    };
    expect(validateReserveCustomerBuyCreateForm(filled)).toBeNull();
    expect(validateReserveCustomerBuyCreateForm({ ...filled, clientSurname: '\u200B' })).toBe('请填写客户姓氏');
    expect(validateReserveCustomerBuyCreateForm({ ...filled, phone: '\u200B' })).toBe('请填写联系电话');
    expect(validateReserveCustomerBuyCreateForm({ ...filled, sourceChannelCode: '\u200B' })).toBe('请填写客户来源');
    expect(validateReserveCustomerBuyCreateForm({ ...filled, buyHouseType: '\u200B' })).toBe('请填写求购房型');
    expect(validateReserveCustomerBuyCreateForm({ ...filled, seekRentAddress: '\u200B' })).toBe('请填写求购位置');
    expect(validateReserveCustomerBuyCreateForm({ ...filled, clientSurname: ' \u200B ' })).toBe('请填写客户姓氏');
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
      '装修需求',
      '求租位置',
      '备注信息',
      '限制300字以内',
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
    for (const ariaLabel of ['求租类型', '着急程度', '装修需求']) {
      expect(html).toContain(`role="group" aria-label="${ariaLabel}"`);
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
    expect(RESERVE_CUSTOMER_SALUTATION_LABELS['先生']).toBe('先生【年轻男性】');
    expect(RESERVE_CUSTOMER_SALUTATION_LABELS['奶奶']).toBe('奶奶【70岁以上】');
    expect([...RESERVE_CUSTOMER_LAYOUT_ROOM_OPTIONS]).toEqual(['1室', '2室', '3室', '4室', '5室', '6室', '7室以上']);
    expect([...RESERVE_CUSTOMER_PURPOSE_OPTIONS]).toEqual(['自住', '办公', '宿舍', '库房', '开麻将馆', '开饭店']);
    expect(RESERVE_CUSTOMER_CONTACT_TYPE_OPTIONS.map((o) => o.label)).toEqual(['电话号码', '微信号', 'QQ号']);
    expect(RESERVE_CUSTOMER_RENT_SCOPE_OPTIONS.map((o) => o.label)).toEqual(['整租', '合租', '不限']);
    expect(RESERVE_CUSTOMER_URGENCY_OPTIONS.map((o) => o.label)).toEqual(['着急', '一般', '不着急']);
    expect([...RESERVE_CUSTOMER_BUY_LAYOUT_ROOM_OPTIONS]).toEqual([
      '1室0厅',
      '1室1厅',
      '2室1厅',
      '2室2厅',
      '3室2厅',
      '4室2厅',
      '5室以上',
    ]);
    expect([...RESERVE_CUSTOMER_DECORATION_DEMAND_OPTIONS]).toEqual(['毛坯房', '简装房', '改装房', '精装房']);
    expect([...RESERVE_CUSTOMER_PAYMENT_METHOD_OPTIONS]).toEqual(['皆可', '全款', '按揭']);
    expect(RESERVE_CUSTOMER_RENT_STATE_OPTIONS.map((o) => o.label)).toEqual([
      '未租',
      '已租',
      '暂不租',
      '电话未接听',
      '转到合租',
      '转到整租',
      '已定',
      '转到集中',
    ]);
    expect(RESERVE_CUSTOMER_BUY_STATE_FILTER_OPTIONS.map((o) => o.label)).toEqual([
      '未购',
      '已购',
      '暂不购',
      '电话未接听',
    ]);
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

      const rentScope = container.querySelector<HTMLElement>('[role="group"][aria-label="求租类型"]')!;
      const buttons = () => [...rentScope.querySelectorAll<HTMLButtonElement>('button')];
      expect(buttons().map((b) => b.textContent?.trim())).toEqual(['整租', '合租', '不限', '集中（旧口径）']);
      expect(buttons().find((b) => b.textContent?.trim() === '集中（旧口径）')?.getAttribute('aria-pressed')).toBe('true');

      const whole = buttons().find((b) => b.textContent?.trim() === '整租')!;
      act(() => whole.click());
      expect(rentScope.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.textContent?.trim()).toBe('整租');
      expect(buttons().map((b) => b.textContent?.trim())).toEqual(['整租', '合租', '不限', '集中（旧口径）']);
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

  it('录入求租 / 求购弹窗都没有「数据来源」下拉，避免暗示已采到枚举', () => {
    for (const html of [renderForm('create'), renderBuyForm()]) {
      expect(html.includes('aria-label="数据来源"')).toBe(false);
      expect(html.includes('>数据来源<')).toBe(false);
    }
  });
});

describe('录入求购弹窗', () => {
  it('标题、已采字段、录入人与底部保存 / 关闭齐全', () => {
    const html = renderBuyForm();
    expect(html).toContain('录入求购');
    for (const label of [
      '店面',
      '客户姓氏',
      '联系电话',
      '客户来源',
      '求购房型',
      '需求户型',
      '求购位置',
      '装修需求',
      '需求面积',
      '价格（万元）',
      '购买用途',
      '付款方式',
      '着急程度',
      '业务员',
      '录入人',
      '备注信息',
      '限制300字以内',
    ]) {
      expect(html).toContain(label);
    }
    for (const ariaLabel of [
      '录入求购店面',
      '录入求购分组',
      '客户姓氏',
      '称呼',
      '联系电话',
      '客户来源',
      '求购房型',
      '需求户型',
      '求购位置',
      '装修需求',
      '购买用途',
      '付款方式',
      '业务员',
      '录入人',
      '备注信息',
    ]) {
      expect(html).toContain(`aria-label="${ariaLabel}"`);
    }
    expect(html).toContain('>保存</button>');
    expect(html).toContain('>关闭</button>');
    expect(html.includes('aria-label="求租类型"')).toBe(false);
    expect(html.includes('aria-label="联系方式类型"')).toBe(false);
  });

  it('求购装修需求表单以同页筛选四项为准，并保留原文重复的户型筛选项', () => {
    const html = renderBuyForm();
    expect(html).toContain('aria-label="装修需求"');
    expect([...RESERVE_CUSTOMER_DECORATION_DEMAND_OPTIONS]).toEqual(['毛坯房', '简装房', '改装房', '精装房']);
    expect([...RESERVE_CUSTOMER_BUY_LAYOUT_FILTER_OPTIONS]).toEqual([
      '全部',
      '1室0厅',
      '1室1厅',
      '1室1厅',
      '2室2厅',
      '3室2厅',
      '4室2厅',
      '5室以上',
    ]);
    expect(RESERVE_CUSTOMER_BUY_LAYOUT_FILTER_OPTIONS.filter((o) => o === '1室1厅')).toHaveLength(2);
  });

  it('录入人显示当前员工 / 编辑显示 createdByName，不显示业务员', () => {
    const memberA = { id: MEMBER_ID, displayName: '测试-勿用 录入员甲' };
    const memberB = { id: '11111111-0004-4000-8000-000000000002', displayName: '测试-勿用 业务员乙' };
    const createForm = createEmptyReserveCustomerBuyQftForm({
      storeId: STORE_ID,
      salesmanMemberId: memberB.id,
      createdByName: memberA.displayName,
    });
    const createHtml = renderToStaticMarkup(
      <ReserveCustomerFormModal
        open
        mode="create"
        form={createForm}
        onFormChange={vi.fn()}
        stores={[{ id: STORE_ID, storeName: '测试-勿用 示例门店A' }]}
        groups={[]}
        members={[memberA, memberB]}
        onSubmit={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(createHtml).toContain('aria-label="录入人"');
    expect(createHtml).toContain(`value="${memberA.displayName}"`);

    const editRow: ReserveCustomerRow = {
      ...BUY_ROW,
      createdByName: memberA.displayName,
      salesmanMemberId: memberB.id,
      salesmanName: memberB.displayName,
    };
    const baseline = reserveCustomerRowToQftEditForm(editRow);
    expect(baseline.createdByName).toBe(memberA.displayName);
    const editHtml = renderToStaticMarkup(
      <ReserveCustomerFormModal
        open
        mode="edit"
        form={baseline}
        onFormChange={vi.fn()}
        stores={[{ id: STORE_ID, storeName: '测试-勿用 示例门店A' }]}
        groups={[]}
        members={[memberA, memberB]}
        onSubmit={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(editHtml).toContain(`value="${memberA.displayName}"`);
    expect(editHtml.includes(`value="${memberB.displayName}"`)).toBe(false);
  });

  it('旧求购行求购房型为空时编辑不设必填，新建仍按已采必填', () => {
    const editForm = {
      ...createEmptyReserveCustomerBuyQftForm({ storeId: STORE_ID, salesmanMemberId: MEMBER_ID }),
      buyHouseType: '',
      layoutRooms: '',
      remark: '测试-勿用 仅改备注',
    };
    const editHtml = renderForm('edit', editForm);
    const editIdx = editHtml.indexOf('aria-label="求购房型"');
    expect(editIdx).toBeGreaterThan(0);
    expect(editHtml.slice(Math.max(0, editIdx - 400), editIdx).includes('required=""')).toBe(false);
    // 求购「需求户型」同样只在创建时必填，旧行 demand_type_code 为空也能保存备注。
    const editLayoutIdx = editHtml.indexOf('aria-label="需求户型"');
    expect(editLayoutIdx).toBeGreaterThan(0);
    expect(editHtml.slice(Math.max(0, editLayoutIdx - 400), editLayoutIdx).includes('required=""')).toBe(false);

    const createHtml = renderBuyForm();
    const createIdx = createHtml.indexOf('aria-label="求购房型"');
    expect(createIdx).toBeGreaterThan(0);
    expect(createHtml.slice(Math.max(0, createIdx - 400), createIdx)).toContain('required=""');
    const createLayoutIdx = createHtml.indexOf('aria-label="需求户型"');
    expect(createLayoutIdx).toBeGreaterThan(0);
    expect(createHtml.slice(Math.max(0, createLayoutIdx - 400), createLayoutIdx)).toContain('required=""');
  });

  it('旧求购行需求户型为空：编辑表单 checkValidity() 通过，只改备注能提交 PATCH', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    apiMock.requests.length = 0;
    const previousCustomers = mockState.customers;
    mockState.customers = [
      {
        ...BUY_ROW,
        buyHouseType: null,
        buyHouseTypeLabel: null,
        demandTypeCode: null,
        layoutRooms: null,
        layoutLabel: null,
      },
    ];
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      await act(async () => root.render(customerTab()));
      await act(async () => container.querySelector<HTMLButtonElement>('tbody .mw-qft-btn-more')!.click());
      const editButton = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
        (button) => button.textContent?.trim() === '编辑资料',
      )!;
      await act(async () => editButton.click());

      const form = container.querySelector<HTMLFormElement>('form[aria-label="编辑求购客源"]')!;
      expect(form).not.toBeNull();
      expect(form.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="需求户型"]')?.textContent?.trim()).toBe(
        '请选择',
      );
      expect(form.checkValidity()).toBe(true);

      const remark = form.querySelector<HTMLTextAreaElement>('textarea[aria-label="备注信息"]')!;
      await act(async () => setNativeTextAreaValue(remark, '测试-勿用 旧求购只改备注'));
      const submit = [...form.querySelectorAll<HTMLButtonElement>('button')].find(
        (button) => button.textContent?.trim() === '保存',
      )!;
      await act(async () => submit.click());

      const patch = apiMock.requests.find((request) => request.method === 'PATCH');
      expect(patch?.path).toBe(`/api/v1/crm/reserve-customers/${BUY_ROW.id}`);
      expect(patch?.body).toEqual({ remark: '测试-勿用 旧求购只改备注' });
    } finally {
      act(() => root.unmount());
      container.remove();
      mockState.customers = previousCustomers;
      vi.unstubAllGlobals();
    }
  });
});

describe('储备客源筛选与更多筛选选项', () => {
  it('求租 / 求购基础与更多筛选项按 batch-E 原文铺齐', () => {
    expect(RESERVE_CUSTOMER_RENT_STATE_OPTIONS.map((o) => o.label)).toEqual([
      '未租',
      '已租',
      '暂不租',
      '电话未接听',
      '转到合租',
      '转到整租',
      '已定',
      '转到集中',
    ]);
    expect(RESERVE_CUSTOMER_BUY_STATE_FILTER_OPTIONS.map((o) => o.label)).toEqual([
      '未购',
      '已购',
      '暂不购',
      '电话未接听',
    ]);
    expect([...RESERVE_CUSTOMER_RENT_DECORATION_FILTER_OPTIONS]).toEqual(['精装', '简装', '毛坯']);
    expect([...RESERVE_CUSTOMER_BUY_DECORATION_FILTER_OPTIONS]).toEqual(['毛坯房', '简装房', '改装房', '精装房']);
    expect([...RESERVE_CUSTOMER_RENT_PRICE_FILTER_OPTIONS]).toEqual([
      '1000以下',
      '1000-2000',
      '2000-5000',
      '5000-10000',
      '10000-20000',
      '20000以上',
    ]);
    expect([...RESERVE_CUSTOMER_BUY_PRICE_FILTER_OPTIONS]).toEqual([
      '50以下',
      '50-100',
      '100-150',
      '150-200',
      '200-300',
      '300以上',
    ]);
    expect([...RESERVE_CUSTOMER_BUY_AREA_FILTER_OPTIONS]).toEqual([
      '全部',
      '50以下',
      '50-100',
      '100-120',
      '120-200',
      '200-300',
      '300以上',
    ]);
    expect([...RESERVE_CUSTOMER_FOLLOW_UP_CYCLE_OPTIONS]).toEqual([
      '未跟进',
      '0-7天',
      '8-15天',
      '16-20天',
      '21-30天',
      '31-50天',
      '50天以上',
    ]);
    expect(RESERVE_CUSTOMER_CONTACT_FILTER_OPTIONS.map((o) => o.label)).toEqual([
      '联系方式',
      '电话号码',
      '微信号',
      'QQ号',
    ]);
  });

  it('数据来源只是列名，不编造枚举；待采集说明可被读屏与悬停看到', () => {
    mockState.customers = [SAMPLE_ROW];
    const html = renderTab();
    expect(html).toContain(RESERVE_CUSTOMER_DATA_SOURCE_PENDING);
    expect(html).toContain('title="' + RESERVE_CUSTOMER_DATA_SOURCE_PENDING + '"');
    expect(RESERVE_CUSTOMER_DATA_SOURCE_PENDING).toBe('数据来源仅列表列名，筛选与录入表单均无该下拉，取值待采集');
  });
});

it('批量改派只展示通过范围校验的接手人，跨店接手人保留所属店面', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const previousCustomers = mockState.customers;
  mockState.customers = [SAMPLE_ROW];
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    act(() => root.render(customerTab([...MEMBERS, {
      id: 'cross-store-agent', displayName: '李四', storeId: 'other-store', storeName: '乙店',
    }])));
    act(() => container.querySelector<HTMLInputElement>('tbody input[type="checkbox"]')!.click());
    const open = [...container.querySelectorAll('button')].find((button) => button.textContent?.trim() === '批量修改业务员 (1)')!;
    act(() => open.click());
    const modal = [...container.querySelectorAll('h3')].find((title) => title.textContent === '批量修改储备客源业务员')!.closest('form')!;
    const [, salesman, follower] = modal.querySelectorAll<HTMLButtonElement>('[role="combobox"]');
    for (const select of [salesman, follower]) {
      act(() => select.click());
      const rows = [...document.querySelectorAll('[role="listbox"] [role="option"]')];
      expect(rows.slice(1).map((option) => option.textContent?.trim())).toEqual(['李四 · 乙店']);
      act(() => select.click());
    }
  } finally {
    act(() => root.unmount());
    mockState.customers = previousCustomers;
    container.remove();
    vi.unstubAllGlobals();
  }
});

describe('求购 tab 交互', () => {
  it('切到求购后列头为求购列序，按钮变「录入求购」，客户状态用求购选项', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const previousCustomers = mockState.customers;
    mockState.customers = [BUY_ROW];
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      act(() => root.render(customerTab()));
      const buyTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (b) => b.textContent?.trim() === '求购',
      )!;
      act(() => buyTab.click());
      expect(container.textContent).toContain('录入求购');
      expect(container.textContent?.includes('录入求租')).toBe(false);
      expect(headerTexts(container.innerHTML)).toEqual(RESERVE_CUSTOMER_BUY_COLUMN_LABELS);
      expect(container.textContent).toContain('高层');
      expect(container.textContent).toContain('按揭');
      expect(container.textContent).toContain('未购');
      expect(container.textContent).toContain('100.00-150.00');
      expect(container.textContent?.includes('数据来源')).toBe(false);
    } finally {
      act(() => root.unmount());
      container.remove();
      mockState.customers = previousCustomers;
      vi.unstubAllGlobals();
    }
  });

  it('展开更多筛选：求租需求户型是待采集禁用控件，不发未采请求', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const previousCustomers = mockState.customers;
    mockState.customers = [];
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      act(() => root.render(customerTab()));
      const more = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
        b.textContent?.includes('更多'),
      )!;
      act(() => more.click());
      const layoutFilter = container.querySelector<HTMLButtonElement>(
        '[role="combobox"][aria-label="需求户型筛选"]',
      )!;
      expect(layoutFilter.textContent?.trim()).toBe(RESERVE_CUSTOMER_RENT_LAYOUT_FILTER_PENDING);
      expect(layoutFilter.disabled).toBe(true);
    } finally {
      act(() => root.unmount());
      container.remove();
      mockState.customers = previousCustomers;
      vi.unstubAllGlobals();
    }
  });

  it('求购按钮未禁用，点击后能打开录入求购弹窗', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const previousCustomers = mockState.customers;
    mockState.customers = [BUY_ROW];
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      act(() => root.render(customerTab()));
      const buyTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (b) => b.textContent?.trim() === '求购',
      )!;
      act(() => buyTab.click());
      const createButton = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === '录入求购',
      )!;
      expect(createButton.disabled).toBe(false);
      const filter = container.querySelector<HTMLButtonElement>('[aria-label="储备客源分组"]')!;
      const options = () => [...document.querySelectorAll('[role="listbox"] [role="option"]')].map((el) => el.textContent);
      act(() => filter.click());
      expect(options()).toEqual(['全部分组', '本店分组']);
      act(() => filter.click());
      act(() => createButton.click());
      expect(container.querySelector('form[aria-label="录入求购"]')).not.toBeNull();
      act(() => container.querySelector<HTMLButtonElement>('[aria-label="录入求购分组"]')!.click());
      expect(options()).toEqual(['请选择分组', '本店分组']);
    } finally {
      act(() => root.unmount());
      container.remove();
      mockState.customers = previousCustomers;
      vi.unstubAllGlobals();
    }
  });
});

describe('我的客源混合口径', () => {
  it('混合列表列头不带（元），求购行万元、求租行元按行标注', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const previousCustomers = mockState.customers;
    mockState.customers = [BUY_ROW, SAMPLE_ROW];
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      act(() => root.render(customerTab()));
      const mineTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (b) => b.textContent?.trim() === '我的客源',
      )!;
      act(() => mineTab.click());
      expect(headerTexts(container.innerHTML)).toEqual(RESERVE_CUSTOMER_MINE_COLUMN_LABELS);
      expect(headerTexts(container.innerHTML)).toContain('价格区间');
      expect(headerTexts(container.innerHTML)).not.toContain('价格区间（元）');
      expect(container.textContent).toContain('100.00-150.00 万元');
      expect(container.textContent).toContain('1000.00-2000.00 元');
    } finally {
      act(() => root.unmount());
      container.remove();
      mockState.customers = previousCustomers;
      vi.unstubAllGlobals();
    }
  });

  it('我的客源基础状态筛选含求购「已购」，价格档位同时提供求租元档与求购万元档', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const previousCustomers = mockState.customers;
    mockState.customers = [BUY_ROW, SAMPLE_ROW];
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      act(() => root.render(customerTab()));
      const mineTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (b) => b.textContent?.trim() === '我的客源',
      )!;
      act(() => mineTab.click());

      const stateTrigger = container.querySelector<HTMLButtonElement>(
        '[role="combobox"][aria-label="客户状态筛选"]',
      )!;
      act(() => stateTrigger.click());
      const stateLabels = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].map((o) =>
        o.textContent?.trim(),
      );
      expect(stateLabels).toContain('已购');
      expect(stateLabels).toContain('已租');
      act(() => stateTrigger.click());

      const score = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
        b.textContent?.includes('更多'),
      )!;
      act(() => score.click());
      const priceTrigger = container.querySelector<HTMLButtonElement>(
        '[role="combobox"][aria-label="价格筛选"]',
      )!;
      act(() => priceTrigger.click());
      const priceLabels = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].map((o) =>
        o.textContent?.trim(),
      );
      expect(priceLabels).toContain('1000以下');
      expect(priceLabels).toContain('100-150');
      expect([...RESERVE_CUSTOMER_MINE_PRICE_FILTER_OPTIONS]).toEqual([
        '1000以下',
        '1000-2000',
        '2000-5000',
        '5000-10000',
        '10000-20000',
        '20000以上',
        '50以下',
        '50-100',
        '100-150',
        '150-200',
        '200-300',
        '300以上',
      ]);
    } finally {
      act(() => root.unmount());
      container.remove();
      mockState.customers = previousCustomers;
      vi.unstubAllGlobals();
    }
  });

  it('列表查询尚未返回时导出按钮禁用且不下载空表，零行结果仍可导出空列表', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    apiMock.downloads.length = 0;
    const previousCustomers = mockState.customers;
    mockState.customers = undefined;
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const onNotice = vi.fn();
    try {
      await act(async () => root.render(customerTab(MEMBERS, onNotice)));
      const exportButton = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === '导出客源',
      )!;
      expect(exportButton.disabled).toBe(true);
      expect(exportButton.getAttribute('title')).toBe('列表数据尚未加载完成，暂不能导出');
      await act(async () => exportButton.click());
      expect(apiMock.downloads).toHaveLength(0);
      expect(onNotice).not.toHaveBeenCalled();

      mockState.customers = [];
      await act(async () => root.render(customerTab(MEMBERS, onNotice)));
      const readyExport = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === '导出客源',
      )!;
      expect(readyExport.disabled).toBe(false);
      await act(async () => readyExport.click());
      expect(apiMock.downloads).toHaveLength(1);
      expect(apiMock.downloads[0]).toBe(`${RESERVE_CUSTOMER_EXPORT_ENDPOINT}?demandKind=RENT`);
      expect(onNotice).toHaveBeenCalledExactlyOnceWith('已导出 0 条客源');
    } finally {
      act(() => root.unmount());
      container.remove();
      mockState.customers = previousCustomers;
      vi.unstubAllGlobals();
    }
  });
  it('求购详情预算显示万元，不写成 ¥ 元', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const previousCustomers = mockState.customers;
    mockState.customers = [BUY_ROW];
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      act(() => root.render(customerTab()));
      const buyTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (b) => b.textContent?.trim() === '求购',
      )!;
      act(() => buyTab.click());
      const view = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === '查看',
      )!;
      act(() => view.click());
      expect(container.textContent).toContain('100.00 ~ 150.00 万元');
      expect(container.textContent?.includes('¥100.00')).toBe(false);
      expect(container.textContent).toContain('带客选房签约（待采集）');
      expect(container.innerHTML.includes(`reserveCustomerId=${BUY_ROW.id}`)).toBe(false);
    } finally {
      act(() => root.unmount());
      container.remove();
      mockState.customers = previousCustomers;
      vi.unstubAllGlobals();
    }
  });

  it('求购行不生成租赁签约链接，求租行保持原入口', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const previousCustomers = mockState.customers;
    mockState.customers = [BUY_ROW];
    const buyContainer = document.body.appendChild(document.createElement('div'));
    const buyRoot = createRoot(buyContainer);
    const rentContainer = document.body.appendChild(document.createElement('div'));
    const rentRoot = createRoot(rentContainer);
    try {
      act(() => buyRoot.render(customerTab()));
      const buyTab = [...buyContainer.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (b) => b.textContent?.trim() === '求购',
      )!;
      act(() => buyTab.click());
      expect(buyContainer.innerHTML.includes(`reserveCustomerId=${BUY_ROW.id}`)).toBe(false);
      expect(buyContainer.textContent).toContain('选房签约（待采集）');
      const buySignButton = [...buyContainer.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
        b.textContent?.includes('选房签约'),
      )!;
      expect(buySignButton.disabled).toBe(true);

      mockState.customers = [SAMPLE_ROW];
      act(() => rentRoot.render(customerTab()));
      expect(rentContainer.innerHTML).toContain(`reserveCustomerId=${SAMPLE_ROW.id}`);
      expect(rentContainer.textContent).toContain('选房签约');
    } finally {
      act(() => buyRoot.unmount());
      buyContainer.remove();
      act(() => rentRoot.unmount());
      rentContainer.remove();
      mockState.customers = previousCustomers;
      vi.unstubAllGlobals();
    }
  });
});

function setNativeTextAreaValue(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function setNativeInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('求购跟进状态写入', () => {
  it('求购页跟进下拉含求购状态，可把未购设为已购并提交 PATCH', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    apiMock.requests.length = 0;
    const previousCustomers = mockState.customers;
    mockState.customers = [{ ...BUY_ROW, clientState: 'NOT_BOUGHT' }];
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      await act(async () => root.render(customerTab()));
      const buyTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (b) => b.textContent?.trim() === '求购',
      )!;
      await act(async () => buyTab.click());
      const followButton = [...container.querySelectorAll<HTMLButtonElement>('tbody button')].find((b) =>
        b.textContent?.includes('跟进'),
      )!;
      await act(async () => followButton.click());
      const trigger = container.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="客源跟进状态"]')!;
      expect(trigger.textContent?.trim()).toBe('未购');
      await act(async () => trigger.click());
      const option = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
        (o) => o.textContent?.trim() === '已购',
      )!;
      expect(option).toBeDefined();
      await act(async () => option.click());
      const textarea = container.querySelector<HTMLTextAreaElement>('textarea')!;
      await act(async () => setNativeTextAreaValue(textarea, '测试-勿用 求购跟进转已购'));
      const submit = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === '保存跟进',
      )!;
      await act(async () => submit.click());
      const patch = apiMock.requests.find((r) => r.method === 'PATCH');
      expect(patch?.path).toBe(`/api/v1/crm/reserve-customers/${BUY_ROW.id}`);
      expect(patch?.body).toEqual({
        clientState: 'BOUGHT',
        followUpNow: true,
        followUpNote: '测试-勿用 求购跟进转已购',
      });
    } finally {
      act(() => root.unmount());
      container.remove();
      mockState.customers = previousCustomers;
      vi.unstubAllGlobals();
    }
  });

  it('打开已有 BOUGHT 求购行时跟进下拉显示已购', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const previousCustomers = mockState.customers;
    mockState.customers = [{ ...BUY_ROW, clientState: 'BOUGHT' }];
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      act(() => root.render(customerTab()));
      const buyTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (b) => b.textContent?.trim() === '求购',
      )!;
      act(() => buyTab.click());
      const followButton = [...container.querySelectorAll<HTMLButtonElement>('tbody button')].find((b) =>
        b.textContent?.includes('跟进'),
      )!;
      act(() => followButton.click());
      const trigger = container.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="客源跟进状态"]')!;
      expect(trigger.textContent?.trim()).toBe('已购');
    } finally {
      act(() => root.unmount());
      container.remove();
      mockState.customers = previousCustomers;
      vi.unstubAllGlobals();
    }
  });

  it('跟进弹窗未改变状态时只提交跟进字段，不提交打开时的 clientState', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    apiMock.requests.length = 0;
    const previousCustomers = mockState.customers;
    mockState.customers = [{ ...BUY_ROW, clientState: 'NOT_BOUGHT' }];
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      await act(async () => root.render(customerTab()));
      const buyTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (b) => b.textContent?.trim() === '求购',
      )!;
      await act(async () => buyTab.click());
      const followButton = [...container.querySelectorAll<HTMLButtonElement>('tbody button')].find((b) =>
        b.textContent?.includes('跟进'),
      )!;
      await act(async () => followButton.click());
      const trigger = container.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="客源跟进状态"]')!;
      expect(trigger.textContent?.trim()).toBe('未购');
      const textarea = container.querySelector<HTMLTextAreaElement>('textarea')!;
      await act(async () => setNativeTextAreaValue(textarea, '测试-勿用 只写跟进不改状态'));
      const submit = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === '保存跟进',
      )!;
      await act(async () => submit.click());
      const patch = apiMock.requests.find((r) => r.method === 'PATCH');
      expect(patch?.body).toEqual({
        followUpNow: true,
        followUpNote: '测试-勿用 只写跟进不改状态',
      });
      expect(patch?.body).not.toHaveProperty('clientState');
    } finally {
      act(() => root.unmount());
      container.remove();
      mockState.customers = previousCustomers;
      vi.unstubAllGlobals();
    }
  });

  it('跟进弹窗临时改选已购后，打开时的 FOLLOWING 仍可改回', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    apiMock.requests.length = 0;
    const previousCustomers = mockState.customers;
    mockState.customers = [{ ...BUY_ROW, clientState: 'FOLLOWING' }];
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      await act(async () => root.render(customerTab()));
      const buyTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (b) => b.textContent?.trim() === '求购',
      )!;
      await act(async () => buyTab.click());
      const followButton = [...container.querySelectorAll<HTMLButtonElement>('tbody button')].find((b) =>
        b.textContent?.includes('跟进'),
      )!;
      await act(async () => followButton.click());
      const trigger = container.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="客源跟进状态"]')!;
      expect(trigger.textContent?.trim()).toBe('有效');
      await act(async () => trigger.click());
      const bought = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
        (o) => o.textContent?.trim() === '已购',
      )!;
      await act(async () => bought.click());
      expect(trigger.textContent?.trim()).toBe('已购');
      await act(async () => trigger.click());
      const optionLabels = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(
        (o) => o.textContent?.trim() ?? '',
      );
      expect(optionLabels).toContain('有效');
      expect(optionLabels).toContain('已购');
    } finally {
      act(() => root.unmount());
      container.remove();
      mockState.customers = previousCustomers;
      vi.unstubAllGlobals();
    }
  });

  it('详情页仅追加跟进记录不提交 clientState，历史 BUY/SIGNED 行保留原状态', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    apiMock.requests.length = 0;
    const previousCustomers = mockState.customers;
    mockState.customers = [{ ...BUY_ROW, clientState: 'SIGNED' }];
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      await act(async () => root.render(customerTab()));
      const buyTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (b) => b.textContent?.trim() === '求购',
      )!;
      await act(async () => buyTab.click());
      const view = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === '查看',
      )!;
      await act(async () => view.click());
      const followTab = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
        b.textContent?.includes('跟进记录'),
      )!;
      await act(async () => followTab.click());
      const input = container.querySelector<HTMLInputElement>('input[placeholder="输入带看/意向跟进纪要..."]')!;
      await act(async () => setNativeInputValue(input, '测试-勿用 历史签约行只追加跟进'));
      const submit = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === '新增跟进',
      )!;
      await act(async () => submit.click());
      const patch = apiMock.requests.find((r) => r.method === 'PATCH');
      expect(patch?.path).toBe(`/api/v1/crm/reserve-customers/${BUY_ROW.id}`);
      expect(patch?.body).toEqual({
        followUpNow: true,
        followUpNote: '测试-勿用 历史签约行只追加跟进',
      });
      expect(patch?.body).not.toHaveProperty('clientState');
    } finally {
      act(() => root.unmount());
      container.remove();
      mockState.customers = previousCustomers;
      vi.unstubAllGlobals();
    }
  });
});

describe('导出口径与联系方式筛选', () => {
  it('导出查询串保留原筛选，去掉非空或空的旧 ids 参数', () => {
    const query = buildReserveCustomerExportQuery('pageSize=100&onlyMine=true&ids=id-a,id-b');
    const params = new URLSearchParams(query);
    expect(params.get('onlyMine')).toBe('true');
    expect(params.has('ids')).toBe(false);
    const empty = new URLSearchParams(buildReserveCustomerExportQuery('pageSize=100&demandKind=RENT&ids='));
    expect(empty.has('ids')).toBe(false);
    expect(empty.get('demandKind')).toBe('RENT');
  });

  it('选微信 / QQ 也把号码带给后端；非超管是否命中原权限不变', () => {
    const query = buildReserveCustomerQftListQuery({
      scopeTab: 'RENT',
      storeId: '',
      groupId: '',
      purposeCode: '',
      clientState: '',
      clientSurname: '',
      phone: '13900000000',
    });
    const params = new URLSearchParams(query);
    expect(params.get('phone')).toBe('13900000000');
    expect(params.get('demandKind')).toBe('RENT');
  });

  it('求租联系方式输入框不再因选择微信 / QQ 而禁用', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const previousCustomers = mockState.customers;
    mockState.customers = [];
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      act(() => root.render(customerTab()));
      const more = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
        b.textContent?.includes('更多'),
      )!;
      act(() => more.click());
      const input = container.querySelector<HTMLInputElement>('input[aria-label="联系方式筛选输入"]')!;
      expect(input.disabled).toBe(false);
      const trigger = container.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="联系方式筛选"]')!;
      act(() => trigger.click());
      const wechat = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
        (o) => o.textContent?.trim() === '微信号',
      )!;
      act(() => wechat.click());
      expect(container.querySelector<HTMLInputElement>('input[aria-label="联系方式筛选输入"]')!.disabled).toBe(false);
    } finally {
      act(() => root.unmount());
      container.remove();
      mockState.customers = previousCustomers;
      vi.unstubAllGlobals();
    }
  });

  it('更多筛选筛出子集后导出，请求带筛选条件，成功提示使用服务端的条数', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    apiMock.downloads.length = 0;
    const previousCustomers = mockState.customers;
    const otherRow = {
      ...SAMPLE_ROW,
      id: '33333333-0000-4000-8000-000000000088',
      clientSurname: '测试-勿用 李',
      urgencyLevel: 'LOW' as const,
    };
    mockState.customers = [SAMPLE_ROW, otherRow];
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const onNotice = vi.fn();
    apiMock.exportCount = '150';
    try {
      await act(async () => root.render(customerTab(MEMBERS, onNotice)));
      const more = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
        b.textContent?.includes('更多'),
      )!;
      await act(async () => more.click());
      const trigger = container.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="着急程度筛选"]')!;
      await act(async () => trigger.click());
      const urgent = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
        (o) => o.textContent?.trim() === '着急',
      )!;
      await act(async () => urgent.click());
      const pagination = container.querySelector('button[aria-label="末页"]')?.closest('.tabular-nums');
      expect(pagination?.querySelector(':scope > span')?.textContent).toBe('显示 1 到 1 条记录');
      const exportButton = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === '导出客源',
      )!;
      await act(async () => exportButton.click());
      expect(apiMock.downloads).toHaveLength(1);
      const url = apiMock.downloads[0];
      const params = new URLSearchParams(url.split('?')[1]);
      expect(params.get('urgencyLevel')).toBe('HIGH');
      expect(params.has('ids')).toBe(false);
      expect(url).toBe(`${RESERVE_CUSTOMER_EXPORT_ENDPOINT}?demandKind=RENT&urgencyLevel=HIGH`);
      const source = readFileSync(path.join(__dirname, 'reserve-customer-tab.tsx'), 'utf8');
      expect(source.includes('范围与列表一致')).toBe(false);
      expect(onNotice).toHaveBeenCalledExactlyOnceWith('已导出 150 条客源');
    } finally {
      act(() => root.unmount());
      container.remove();
      mockState.customers = previousCustomers;
      apiMock.exportCount = '0';
      vi.unstubAllGlobals();
    }
  });

  it('#205 从后续页导出，复用全部筛选且不传页码和 ids，提示服务端的实际条数与截断', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    apiMock.downloads.length = 0;
    apiMock.exportCount = '150';
    const previousCustomers = mockState.customers;
    mockState.customers = Array.from({ length: 150 }, (_, index) => ({
      ...SAMPLE_ROW, id: `测试-勿用-${index}`, clientSurname: `测试-勿用 导出-${index}`, urgencyLevel: 'HIGH',
    }));
    const onNotice = vi.fn();
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      await act(async () => root.render(customerTab(MEMBERS, onNotice)));
      const more = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('更多'))!;
      await act(async () => more.click());
      const urgency = container.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="着急程度筛选"]')!;
      await act(async () => urgency.click());
      const urgent = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
        .find((option) => option.textContent?.trim() === '着急')!;
      await act(async () => urgent.click());
      const lastPage = container.querySelector<HTMLButtonElement>('button[aria-label="末页"]')!;
      await act(async () => lastPage.click());
      const recordRange = lastPage.closest('.tabular-nums')?.querySelector(':scope > span');
      expect(recordRange?.textContent).toBe('显示 141 到 150 条记录');
      const listParams = new URLSearchParams(mockState.listQuery);
      expect(listParams.get('page')).toBe('8');
      expect(listParams.get('urgencyLevel')).toBe('HIGH');

      const exportButton = [...container.querySelectorAll<HTMLButtonElement>('button')]
        .find((button) => button.textContent?.trim() === '导出客源')!;
      await act(async () => exportButton.click());
      expect(apiMock.downloads).toEqual([`${RESERVE_CUSTOMER_EXPORT_ENDPOINT}?demandKind=RENT&urgencyLevel=HIGH`]);
      expect(onNotice).toHaveBeenCalledExactlyOnceWith('已导出 150 条客源');

      apiMock.exportCount = '5000';
      apiMock.exportTruncated = 'true';
      await act(async () => exportButton.click());
      const toolNotice = container.querySelector('div[class~="border-[#f3d9a8]"]');
      expect(toolNotice?.textContent).toBe('仅导出前 5000 条客源，请缩小筛选范围后再导出其余客源。');
      expect(onNotice.mock.calls).toEqual([['已导出 150 条客源'], ['']]);
    } finally {
      act(() => root.unmount());
      container.remove();
      mockState.customers = previousCustomers;
      apiMock.exportCount = '0';
      apiMock.exportTruncated = 'false';
      vi.unstubAllGlobals();
    }
  });

  it('#205 导出查询串完整传递更多筛选，仅移除分页、列表小计和行 ID', () => {
    const moreFilters = {
      ...EMPTY_RESERVE_CUSTOMER_MORE_FILTERS,
      decorationDemand: '精装',
      rentScope: 'WHOLE',
      layoutRooms: '1室1厅',
      areaBand: '50-100',
      priceBand: '100-150',
      urgencyLevel: 'HIGH',
      contactType: 'QQ',
      phone: '13900000000',
      salesmanMemberId: MEMBER_ID,
      createdFrom: '2026-11-29',
      createdTo: '2026-11-30',
      sourceChannelCode: '58同城',
      followUpCycle: '未跟进',
    };
    const listQuery = buildReserveCustomerQftListQuery({
      scopeTab: 'MINE', storeId: STORE_ID, groupId: '测试-勿用-分组',
      purposeCode: '自住', clientState: 'BOOKED', clientSurname: ' 测试-勿用 ', moreFilters, page: 2, pageSize: 20,
    });
    expect(Object.fromEntries(new URLSearchParams(buildReserveCustomerExportQuery(`${listQuery}&ids=测试-勿用`))))
      .toEqual({
        ...moreFilters,
        onlyMine: 'true',
        storeId: STORE_ID,
        groupId: '测试-勿用-分组',
        purposeCode: '自住',
        clientState: 'BOOKED',
        clientSurname: '测试-勿用',
      });
  });
});

describe('预算单位格式化', () => {
  it('求购按万元、求租按元，不做单位换算', () => {
    expect(formatReserveCustomerMoneyRange('100.00', '150.00', 'BUY')).toBe('100.00-150.00 万元');
    expect(formatReserveCustomerMoneyRange('1000.00', '2000.00', 'RENT')).toBe('1000.00-2000.00 元');
    expect(formatReserveCustomerMoneyRange(null, null, 'BUY')).toBeNull();
    expect(formatReserveCustomerMoneyRange('100.00', null, 'BUY')).toBe('100.00- 万元');
  });
});

describe('编辑客源时粘贴了掩码电话', () => {
  it.each(['+86138****0000', '138***0000', '1381234*0000'])('阻止提交 %j', (phone) => {
    const baseline = reserveCustomerRowToQftEditForm(SAMPLE_ROW);
    expect(() => buildReserveCustomerQftEditBody({ ...baseline, phone }, baseline)).toThrow('请填写完整的联系电话');
  });
});

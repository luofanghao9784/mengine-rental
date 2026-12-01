import React from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// 静态渲染不需要真实请求：把 react-query 与工作门店 hook 打桩，只验证 DOM 结构。
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: undefined }),
}));
vi.mock('@/lib/work-stores', () => ({
  useWorkStores: () => ({ data: undefined }),
}));
import {
  RESERVE_HOUSING_CHART_FORM_PENDING,
  RESERVE_HOUSING_COLUMN_LABELS,
  RESERVE_HOUSING_COLUMNS,
  RESERVE_HOUSING_DETAIL_OPTIONS,
  RESERVE_HOUSING_EMPTY_TEXT,
  RESERVE_HOUSING_EXPECTED_PAYMENT_OPTIONS,
  RESERVE_HOUSING_KEY_MEANING_PENDING,
  RESERVE_HOUSING_LIST_CUSTOMIZE_COLUMNS,
  RESERVE_HOUSING_LIST_CUSTOMIZE_PROMPT,
  RESERVE_HOUSING_SALUTATION_OPTIONS,
  RESERVE_HOUSING_SOURCE_OPTIONS,
  RESERVE_HOUSING_TRUSTEESHIP_MARKET_OPTIONS,
  RESERVE_HOUSING_TRUSTEESHIP_TENANT_OPTIONS,
  RESERVE_HOUSING_TRUSTEESHIP_YEAR_SHORTCUTS,
  formatReserveHousingLayout,
  formatReserveHousingSuitableTypes,
} from './reserve-housing-columns';
import { ReserveHousingTab, buildReserveHousingEditFormState } from './reserve-housing-tab';
import { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';
import {
  EMPTY_DETAIL_INFO,
  EMPTY_TRUSTEESHIP_INFO,
  RESERVE_HOUSING_REQUIRED_FIELDS,
  ReserveHousingFormModal,
  buildReserveHousingFormBody,
  createEmptyReserveHousingForm,
  type ReserveHousingFormState,
} from './reserve-housing-form-modal';
import type { ReserveHousingRow } from './crm-types';

const STORES = [{ id: '11111111-0002-4000-8000-000000000001', storeName: '测试-勿用 示例门店A' }];
const MEMBERS = [{ id: '11111111-0004-4000-8000-000000000001', displayName: '测试-勿用 张三' }];


const TAB_MEMBERS = [{ id: '11111111-0004-4000-8000-000000000001', displayName: '测试-勿用 张三' }];

function renderTab(rankings?: React.ComponentProps<typeof ReserveHousingTab>['rankings']) {
  return renderToStaticMarkup(
    <ReserveHousingTab
      tabButtons={<span>储备房源 / 储备客源 页签</span>}
      canBatchSalesman
      onOpenProtectSettings={vi.fn()}
      onOpenRankings={vi.fn()}
      onRefresh={async () => undefined}
      onNotice={vi.fn()}
      onError={vi.fn()}
      memberMap={new Map(TAB_MEMBERS.map((m) => [m.id, m.displayName]))}
      members={TAB_MEMBERS}
      profileCompanyId="11111111-1111-4111-8111-111111111111"
      profileDisplayName="测试-勿用 张三"
      profileMemberId={TAB_MEMBERS[0].id}
      rankings={rankings}
    />,
  );
}

function renderForm(
  overrides: Partial<ReserveHousingFormState> = {},
  modalProps: Partial<React.ComponentProps<typeof ReserveHousingFormModal>> = {},
) {
  return renderToStaticMarkup(
    <ReserveHousingFormModal
      open
      mode="create"
      form={{ ...createEmptyReserveHousingForm(STORES[0].id, MEMBERS[0].id), ...overrides }}
      onFormChange={vi.fn()}
      businessType="WHOLE"
      onBusinessTypeChange={vi.fn()}
      plateType="PRIVATE"
      onPlateTypeChange={vi.fn()}
      stores={STORES}
      members={MEMBERS}
      onSubmit={vi.fn()}
      onSubmitAndNext={vi.fn()}
      onClose={vi.fn()}
      {...modalProps}
    />,
  );
}

describe('储备房源列：列头与顺序', () => {
  it('19 个列头按全房通截图顺序排列，倒数第二是空列头，最后是其他操作', () => {
    expect(RESERVE_HOUSING_COLUMN_LABELS).toEqual([
      '店面',
      '区域',
      '物业地址',
      '商圈',
      '门牌号',
      '户型',
      '建筑面积',
      '装修情况',
      '业主姓氏',
      '业主报价（元）',
      '来源渠道',
      '业务员',
      '录入日期',
      '录入人员',
      '钥匙',
      '跟进人',
      '房源状态',
      '',
      '其他操作',
    ]);
    expect(RESERVE_HOUSING_COLUMNS).toHaveLength(19);
  });

  it('空态文案是「暂无数据」原文', () => {
    expect(RESERVE_HOUSING_EMPTY_TEXT).toBe('暂无数据');
  });

  it('户型列拼成 N室N厅N卫N厨，全空返回 null', () => {
    expect(
      formatReserveHousingLayout({ layoutRooms: 3, layoutHalls: 1, layoutBaths: 1, layoutKitchens: 1 }),
    ).toBe('3室1厅1卫1厨');
    expect(formatReserveHousingLayout({ layoutRooms: 2, layoutHalls: null, layoutBaths: null, layoutKitchens: null })).toBe(
      '2室',
    );
    expect(
      formatReserveHousingLayout({ layoutRooms: null, layoutHalls: null, layoutBaths: null, layoutKitchens: null }),
    ).toBeNull();
  });

  it('适合业态按整租 / 合租 / 普租原文显示，未知值原样保留', () => {
    expect(formatReserveHousingSuitableTypes(['WHOLE', 'GENERAL'])).toEqual(['整租', '普租']);
    expect(formatReserveHousingSuitableTypes(['JOINT'])).toEqual(['合租']);
    expect(formatReserveHousingSuitableTypes(null)).toEqual([]);
    expect(formatReserveHousingSuitableTypes(['OTHER'])).toEqual(['OTHER']);
  });
});

describe('录入房源弹窗：必填星号与字段', () => {
  it('必填项覆盖 batch-E 的十一个星号字段', () => {
    expect(RESERVE_HOUSING_REQUIRED_FIELDS.map((f) => f.label)).toEqual([
      '所属店面',
      '渠道来源',
      '业主姓氏',
      '物业地址',
      '户型',
      '门牌号',
      '装修类型',
      '业主报价',
      '业务员',
      '适合业态',
      '联系电话',
    ]);
  });

  it('弹窗含基本信息、详细信息、委托信息、托管信息、备注信息五节与两个按钮', () => {
    const html = renderForm();
    for (const text of [
      '基本信息',
      '详细信息',
      '委托信息',
      '托管信息',
      '备注信息',
      '保存并结束',
      '保存并下一步',
      '录入房源',
    ]) {
      expect(html.includes(text), `弹窗缺少「${text}」`).toBe(true);
    }
    const missing: string[] = [];
    for (const aria of [
      '录入房源所属店面',
      '录入房源渠道来源',
      '业主姓氏',
      '业主称谓',
      '物业地址',
      '户型室',
      '户型厅',
      '户型卫',
      '户型厨',
      '门牌号',
      '装修类型',
      '业主报价',
      '业务员',
      '适合业态 整租',
      '适合业态 合租',
      '适合业态 普租',
      '业主联系电话',
      '建筑面积',
      '套内面积',
      '期望付款',
      '户型评价',
      '采光情况',
      '噪音情况',
      '小区配套',
      '公交站点',
      '地铁站点',
      '委托类型',
      '装修改造',
      '家具添置',
      '市场情况',
      '租赁人群',
      '预估利润',
      '托管年限',
      '总免租期',
      '押金',
      '评估价格',
      '备注',
    ]) {
      if (!html.includes(`aria-label="${aria}"`)) missing.push(aria);
    }
    expect(missing).toEqual([]);
  });

  it('必填控件带 required 属性，必填星号渲染为 *', () => {
    const html = renderForm();
    // 10 个 required 控件（含适合业态三个单选）各带一个 required 占位 input。
    expect(html.match(/required=""/g)?.length).toBe(13);
    expect(html.match(/<span class="text-\[#d4380d\]">\*<\/span>/g)?.length).toBe(11);
  });

  it('委托类型只做独家 / 非独家，其余委托字段标待采集', () => {
    const html = renderForm({ entrustType: 'EXCLUSIVE' });
    // 锁定具体单选节点，不能被「非独家」里的「独家」子串带过。
    const exclusiveBlock = html.slice(
      html.indexOf('aria-label="委托类型 独家"'),
      html.indexOf('aria-label="委托类型 非独家"'),
    );
    expect(exclusiveBlock.includes('checked=""')).toBe(true);
    const nonExclusiveBlock = html.slice(
      html.indexOf('aria-label="委托类型 非独家"'),
      html.indexOf('data-testid="entrust-pending"'),
    );
    expect(nonExclusiveBlock.includes('checked=""')).toBe(false);
    expect(html.includes('其余委托信息待采集')).toBe(true);
  });

  it('托管信息按 batch-E 原文铺齐，金额只原样展示不重算', () => {
    const html = renderForm();
    for (const label of [
      '装修改造（元）',
      '家具添置（元）',
      '市场情况',
      '租赁人群',
      '预估利润（元/年）',
      '托管年限（年）',
      '总免租期（天）',
      '押金（元）',
      '评估价格（元/月）',
      '限制1500以内',
    ]) {
      expect(html.includes(label), `托管信息缺少「${label}」`).toBe(true);
    }
    for (const shortcut of RESERVE_HOUSING_TRUSTEESHIP_YEAR_SHORTCUTS) {
      expect(html.includes(`>${shortcut}</button>`)).toBe(true);
    }
  });

  it('保存并下一步标注待采集，并写明内部约定', () => {
    const html = renderForm();
    expect(html.includes('保存并下一步')).toBe(true);
    expect(html.includes('保存后清空表单，继续录入下一套')).toBe(true);
  });

  it('保存并下一步与保存并结束都是 submit，共用同一套原生必填校验', () => {
    const html = renderForm();
    const buttonMarkup = (text: string) => {
      const end = html.indexOf(text);
      const start = html.lastIndexOf('<button', end);
      return html.slice(start, html.indexOf('</button>', end) + '</button>'.length);
    };
    expect(buttonMarkup('保存并下一步').includes('type="submit"')).toBe(true);
    expect(buttonMarkup('保存并结束').includes('type="submit"')).toBe(true);
    // 不能退化成普通按钮直接 submitForm，绕过浏览器必填校验。
    expect(/<button[^>]*type="button"[^>]*>[^<]*保存并下一步/.test(html)).toBe(false);
  });

  it('编辑时有权改价的人清空报价，不被 required 拦住（与主动清空口径一致）', () => {
    const html = renderForm({ expectedPrice: '' }, { mode: 'edit' });
    const priceBlock = html.slice(html.indexOf('aria-label="业主报价"') - 80, html.indexOf('aria-label="业主报价"') + 160);
    expect(priceBlock.includes('required=""')).toBe(false);
    expect(priceBlock.includes('disabled=""')).toBe(false);
  });

  it('编辑且报价遮蔽时，业主报价禁用、非必填并显示占位提示（B1）', () => {
    const html = renderForm(
      { expectedPrice: '' },
      { mode: 'edit', expectedPriceHidden: true },
    );
    expect(html.includes('无权查看，保持原报价')).toBe(true);
    expect(html.includes('disabled=""')).toBe(true);
    const priceBlock = html.slice(html.indexOf('aria-label="业主报价"') - 80, html.indexOf('aria-label="业主报价"') + 120);
    expect(priceBlock.includes('required=""')).toBe(false);
  });
});

describe('录入房源请求体：新列与空值', () => {
  it('把新列、适合业态、详细信息、托管信息与备注折进请求体，空串折成 null', () => {
    const form: ReserveHousingFormState = {
      ...createEmptyReserveHousingForm(STORES[0].id, MEMBERS[0].id),
      ownerSurname: '测试-勿用 张三',
      ownerSalutation: '先生【年轻男性】',
      propertyAddress: '测试-勿用 小区A 1栋101',
      doorNumber: '101',
      layoutRooms: '3',
      layoutHalls: '1',
      layoutBaths: '0',
      layoutKitchens: '1',
      buildingArea: '88.5',
      innerArea: '',
      buildingNo: '1幢',
      floorNo: '6层',
      unitNo: '2单元',
      renovationState: '精装房',
      expectedPrice: '1800',
      sourceChannelCode: '58同城',
      suitableTypes: ['WHOLE'],
      expectedPayment: '季度付',
      entrustType: 'EXCLUSIVE',
      keyNote: '测试-勿用 钥匙在门店',
      detailInfo: { ...EMPTY_DETAIL_INFO, layoutComment: '方正', subwayStation: '   ' },
      trusteeshipInfo: { ...EMPTY_TRUSTEESHIP_INFO, renovationCost: '10000', trusteeshipYears: '3' },
      remark: '测试-勿用 备注',
    };

    const body = buildReserveHousingFormBody({ form, businessType: 'WHOLE', plateType: 'PRIVATE', mode: 'create' });
    expect(body).toEqual({
      storeId: STORES[0].id,
      businessType: 'WHOLE',
      plateType: 'PRIVATE',
      salesmanMemberId: MEMBERS[0].id,
      propertyAddress: '测试-勿用 小区A 1栋101',
      ownerSurname: '测试-勿用 张三',
      sourceChannelCode: '58同城',
      renovationState: '精装房',
      expectedPrice: '1800',
      ownerPhone: null,
      doorNumber: '101',
      layoutRooms: 3,
      layoutHalls: 1,
      layoutBaths: 0,
      layoutKitchens: 1,
      buildingArea: '88.5',
      innerArea: null,
      buildingNo: '1幢',
      floorNo: '6层',
      unitNo: '2单元',
      suitableTypes: ['WHOLE'],
      expectedPayment: '季度付',
      entrustType: 'EXCLUSIVE',
      keyNote: '测试-勿用 钥匙在门店',
      ownerSalutation: '先生【年轻男性】',
      detailInfo: { layoutComment: '方正' },
      trusteeshipInfo: { renovationCost: '10000', trusteeshipYears: '3' },
      remark: '测试-勿用 备注',
    });
  });

  it('编辑模式不传 storeId，电话留空时不带 ownerPhone 键', () => {
    const form: ReserveHousingFormState = {
      ...createEmptyReserveHousingForm(STORES[0].id, MEMBERS[0].id),
      propertyAddress: '测试-勿用 小区B',
      ownerPhone: '',
    };
    const body = buildReserveHousingFormBody({ form, businessType: 'JOINT', plateType: 'PUBLIC', mode: 'edit' });
    expect(Object.keys(body)).toEqual(
      expect.not.arrayContaining(['storeId']),
    );
    expect(Object.keys(body)).toEqual(
      expect.not.arrayContaining(['ownerPhone']),
    );
  });

  it('编辑只改备注时不整包回写 detailInfo / trusteeshipInfo，旧 ventilation 等存量键交给服务端保留', () => {
    const detailOriginal = {
      ...EMPTY_DETAIL_INFO,
      layoutComment: '方正',
      lighting: '通透',
      noise: '安静',
      communityFacilities: '好',
      busStation: '步行5分钟内',
      subwayStation: '步行10分钟内',
    };
    const trustOriginal = {
      ...EMPTY_TRUSTEESHIP_INFO,
      renovationCost: '10000',
      estimatedProfit: '30000',
      deposit: '1800.00',
    };
    const form: ReserveHousingFormState = {
      ...createEmptyReserveHousingForm(STORES[0].id, MEMBERS[0].id),
      propertyAddress: '测试-勿用 小区C',
      remark: '测试-勿用 只改备注',
      detailInfo: { ...detailOriginal },
      trusteeshipInfo: { ...trustOriginal },
      detailInfoOriginal: detailOriginal,
      trusteeshipInfoOriginal: trustOriginal,
    };
    const body = buildReserveHousingFormBody({ form, businessType: 'WHOLE', plateType: 'PRIVATE', mode: 'edit' });
    expect(Object.keys(body)).toEqual(expect.not.arrayContaining(['detailInfo']));
    expect(Object.keys(body)).toEqual(expect.not.arrayContaining(['trusteeshipInfo']));
    expect(body.remark).toBe('测试-勿用 只改备注');
  });

  it('编辑只改一个详细字段时只提交该键，清空写成 null，其它存量键交给服务端合并', () => {
    const detailOriginal = {
      ...EMPTY_DETAIL_INFO,
      layoutComment: '方正',
      lighting: '通透',
      noise: '安静',
    };
    const form: ReserveHousingFormState = {
      ...createEmptyReserveHousingForm(STORES[0].id, MEMBERS[0].id),
      propertyAddress: '测试-勿用 小区D',
      detailInfo: { ...detailOriginal, lighting: '偏暗', noise: '' },
      detailInfoOriginal: detailOriginal,
    };
    const body = buildReserveHousingFormBody({ form, businessType: 'WHOLE', plateType: 'PRIVATE', mode: 'edit' });
    expect(body.detailInfo).toEqual({ lighting: '偏暗', noise: null });
  });

  it('托管押金被遮蔽时只改其他托管字段，请求体不带 deposit，保留原押金', () => {
    const trustOriginal = {
      ...EMPTY_TRUSTEESHIP_INFO,
      renovationCost: '10000',
      // 无权限时回显为空，提交时也不能把空串写回。
      deposit: '',
    };
    const form: ReserveHousingFormState = {
      ...createEmptyReserveHousingForm(STORES[0].id, MEMBERS[0].id),
      propertyAddress: '测试-勿用 小区E',
      trusteeshipInfo: { ...trustOriginal, renovationCost: '12000' },
      trusteeshipInfoOriginal: trustOriginal,
    };
    const body = buildReserveHousingFormBody({ form, businessType: 'WHOLE', plateType: 'PRIVATE', mode: 'edit' });
    expect(body.trusteeshipInfo).toEqual({ renovationCost: '12000' });
    expect((body.trusteeshipInfo as Record<string, unknown>).deposit).toBeUndefined();
  });

  it('报价与押金同时被遮蔽时，输入回显为空串且请求体都不带这两个字段', () => {
    const row: ReserveHousingRow = {
      id: '11111111-2222-4222-8222-000000000009',
      storeId: STORES[0].id,
      storeName: STORES[0].storeName,
      businessType: 'WHOLE',
      plateType: 'PRIVATE',
      auditStatus: 'PENDING',
      propertyAddress: '测试-勿用 小区E1 报价押金同时遮蔽',
      ownerSurname: '测试-勿用 王五',
      ownerPhoneMasked: '138****0000',
      sourceChannelCode: null,
      renovationState: null,
      expectedPrice: REDACTED_MONEY,
      salesmanMemberId: MEMBERS[0].id,
      followerMemberId: null,
      creatorMemberId: MEMBERS[0].id,
      followUpAt: null,
      trusteeshipInfo: { renovationCost: '10000.00', deposit: REDACTED_MONEY },
    };
    const { form, priceHidden, depositHidden } = buildReserveHousingEditFormState(row);
    expect(priceHidden).toBe(true);
    expect(depositHidden).toBe(true);
    expect(form.expectedPrice).toBe('');
    expect(form.trusteeshipInfo.deposit).toBe('');

    const originalPayload = buildReserveHousingFormBody(
      { form, businessType: 'WHOLE', plateType: 'PRIVATE', mode: 'edit' },
      { expectedPriceUnchanged: priceHidden },
    );
    const body = buildReserveHousingFormBody(
      {
        form: { ...form, originalPayload, remark: '测试-勿用 只改备注' },
        businessType: 'WHOLE',
        plateType: 'PRIVATE',
        mode: 'edit',
      },
      { expectedPriceUnchanged: priceHidden },
    );
    expect(Object.keys(body)).toEqual(expect.not.arrayContaining(['expectedPrice']));
    expect(Object.prototype.hasOwnProperty.call(body, 'trusteeshipInfo')).toBe(false);
    expect(JSON.stringify(body)).not.toContain('无权查看，保持原报价');
    expect(JSON.stringify(body)).not.toContain('无权查看，保持原押金');
  });

  it('旧行编辑保留多值 suitableTypes（整租 + 普租），新建单选另测', () => {
    const form: ReserveHousingFormState = {
      ...createEmptyReserveHousingForm(STORES[0].id, MEMBERS[0].id),
      propertyAddress: '测试-勿用 小区F',
      suitableTypes: ['WHOLE', 'GENERAL'],
    };
    const body = buildReserveHousingFormBody({ form, businessType: 'WHOLE', plateType: 'PRIVATE', mode: 'edit' });
    expect(body.suitableTypes).toEqual(['WHOLE', 'GENERAL']);
  });

  it('旧行业务员为空时编辑回显保持为空，请求体也不补当前登录人', () => {
    const row: ReserveHousingRow = {
      id: '11111111-2222-4222-8222-000000000001',
      storeId: STORES[0].id,
      storeName: STORES[0].storeName,
      businessType: 'WHOLE',
      plateType: 'PRIVATE',
      auditStatus: 'PENDING',
      propertyAddress: '测试-勿用 小区F0 空业务员',
      ownerSurname: '测试-勿用 李四',
      ownerPhoneMasked: '138****0000',
      sourceChannelCode: null,
      renovationState: null,
      expectedPrice: '1800.00',
      salesmanMemberId: null,
      followerMemberId: null,
      creatorMemberId: MEMBERS[0].id,
      followUpAt: null,
    };
    const { form } = buildReserveHousingEditFormState(row);
    expect(form.salesmanMemberId).toBe('');
    expect(form.salesmanMemberIdOriginal).toBe('');
    const body = buildReserveHousingFormBody({
      form: { ...form, remark: '测试-勿用 只改备注' },
      businessType: 'WHOLE',
      plateType: 'PRIVATE',
      mode: 'edit',
    });
    // 未改动业务员时完全省略该键，服务端保持未分配，也不补当前登录人。
    expect(Object.prototype.hasOwnProperty.call(body, 'salesmanMemberId')).toBe(false);
    expect(body.remark).toBe('测试-勿用 只改备注');
  });

  it('改派后保存旧备注草稿：未改业务员不发送旧值，别人刚改派的新业务员不被写回', () => {
    const row: ReserveHousingRow = {
      id: '11111111-2222-4222-8222-000000000003',
      storeId: STORES[0].id,
      storeName: STORES[0].storeName,
      businessType: 'WHOLE',
      plateType: 'PRIVATE',
      auditStatus: 'PENDING',
      propertyAddress: '测试-勿用 小区F2 改派后旧草稿',
      ownerSurname: '测试-勿用 赵六',
      ownerPhoneMasked: '138****0000',
      sourceChannelCode: 'walk_in',
      renovationState: '精装',
      expectedPrice: '1800.00',
      salesmanMemberId: MEMBERS[0].id,
      followerMemberId: null,
      creatorMemberId: MEMBERS[0].id,
      followUpAt: null,
    };
    // 打开草稿时业务员是张三；随后别人在后台把房源改派给李四，本草稿的初值仍是张三。
    const { form } = buildReserveHousingEditFormState(row);
    const body = buildReserveHousingFormBody({
      form: { ...form, remark: '测试-勿用 只改备注' },
      businessType: 'WHOLE',
      plateType: 'PRIVATE',
      mode: 'edit',
    });
    expect(Object.prototype.hasOwnProperty.call(body, 'salesmanMemberId')).toBe(false);
    expect(body.remark).toBe('测试-勿用 只改备注');

    // 用户明确改选业务员时才发送，不能因为「和初值不同」漏掉真正改派。
    const nextMemberId = '11111111-0004-4000-8000-000000000002';
    const changed = buildReserveHousingFormBody({
      form: { ...form, salesmanMemberId: nextMemberId },
      businessType: 'WHOLE',
      plateType: 'PRIVATE',
      mode: 'edit',
    });
    expect(changed.salesmanMemberId).toBe(nextMemberId);
  });

  it('缺押金键旧行经接口回显 *** 时，编辑表单锁定押金输入', () => {
    const row: ReserveHousingRow = {
      id: '11111111-2222-4222-8222-000000000002',
      storeId: STORES[0].id,
      storeName: STORES[0].storeName,
      businessType: 'WHOLE',
      plateType: 'PRIVATE',
      auditStatus: 'PENDING',
      propertyAddress: '测试-勿用 小区F1 缺押金键',
      ownerSurname: '测试-勿用 王五',
      ownerPhoneMasked: '138****0000',
      sourceChannelCode: null,
      renovationState: null,
      expectedPrice: '1800.00',
      salesmanMemberId: MEMBERS[0].id,
      followerMemberId: null,
      creatorMemberId: MEMBERS[0].id,
      followUpAt: null,
      trusteeshipInfo: { renovationCost: '10000.00', deposit: REDACTED_MONEY },
    };
    const { form, depositHidden } = buildReserveHousingEditFormState(row);
    expect(depositHidden).toBe(true);
    expect(form.trusteeshipInfo.deposit).toBe('');
    const html = renderForm(form, { mode: 'edit', trusteeshipDepositHidden: true });
    expect(html).toContain('无权查看，保持原押金');
    expect(html).toMatch(/aria-label="押金"[^>]*disabled/);
  });

  it('明确清空后的 detailInfo 或异常非字符串 squareness 回填时保持安全空串', () => {
    const baseRow: ReserveHousingRow = {
      id: '11111111-2222-4222-8222-000000000004',
      storeId: STORES[0].id,
      storeName: STORES[0].storeName,
      businessType: 'WHOLE',
      plateType: 'PRIVATE',
      auditStatus: 'PENDING',
      propertyAddress: '测试-勿用 小区F3 详情回填',
      ownerSurname: '测试-勿用 赵六',
      ownerPhoneMasked: '138****0000',
      sourceChannelCode: null,
      renovationState: null,
      expectedPrice: '1800.00',
      salesmanMemberId: MEMBERS[0].id,
      followerMemberId: null,
      creatorMemberId: MEMBERS[0].id,
      followUpAt: null,
    };

    // 显式清空 layoutComment（含 null）后，不得再用历史 squareness 补回旧值。
    const cleared = buildReserveHousingEditFormState({
      ...baseRow,
      detailInfo: { layoutComment: null, squareness: '旧方正', ventilation: '南北通透' },
    });
    expect(cleared.form.detailInfo.layoutComment).toBe('');

    // 非字符串异常 squareness 应回填为空串，避免后续 .trim() 抛错。
    const malformed = buildReserveHousingEditFormState({
      ...baseRow,
      detailInfo: { squareness: 123, lighting: 456 },
    });
    expect(malformed.form.detailInfo.layoutComment).toBe('');
    expect(malformed.form.detailInfo.lighting).toBe('');
    const body = buildReserveHousingFormBody({
      form: { ...malformed.form, remark: '只改备注' },
      businessType: 'WHOLE',
      plateType: 'PRIVATE',
      mode: 'edit',
    });
    expect(body.remark).toBe('只改备注');
  });
});

describe('已采下拉与钥匙：只锁定 batch-E 原文，不臆造枚举', () => {
  it('期望付款为已采七项，不再保留「选项待采集」', () => {
    expect([...RESERVE_HOUSING_EXPECTED_PAYMENT_OPTIONS]).toEqual([
      '月付',
      '二月付',
      '季度付',
      '半年付',
      '年付',
      '二年付',
      '全额支付',
    ]);
  });

  it('称谓为已采八项原文', () => {
    expect([...RESERVE_HOUSING_SALUTATION_OPTIONS]).toEqual([
      '先生【年轻男性】',
      '小姐【年轻女性】',
      '大哥【30-50岁】',
      '女士【30-50岁】',
      '叔叔【50-70岁】',
      '阿姨【50-70岁】',
      '爷爷【70岁以上】',
      '奶奶【70岁以上】',
    ]);
  });

  it('来源渠道为已采十一项原文', () => {
    expect([...RESERVE_HOUSING_SOURCE_OPTIONS]).toEqual([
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
  });

  it('详细信息逐字保留「临闹事」「步行20分种以上」，不再有独立通风 / 方正输入', () => {
    expect([...RESERVE_HOUSING_DETAIL_OPTIONS.layoutComment]).toEqual(['方正', '客厅异形', '卧室异形']);
    expect([...RESERVE_HOUSING_DETAIL_OPTIONS.noise]).toEqual(['安静', '噪音大', '临正街', '临闹事']);
    expect([...RESERVE_HOUSING_DETAIL_OPTIONS.busStation]).toEqual([
      '步行5分钟内',
      '步行10分钟内',
      '步行15分钟内',
      '步行20分钟内',
      '步行20分种以上',
    ]);
    expect([...RESERVE_HOUSING_DETAIL_OPTIONS.subwayStation]).toEqual([
      '步行5分钟内',
      '步行10分钟内',
      '步行15分钟内',
      '步行20分钟内',
      '步行20分种以上',
    ]);
    const html = renderForm();
    expect(html.includes('aria-label="通风"')).toBe(false);
    expect(html.includes('aria-label="方正"')).toBe(false);
  });

  it('托管信息市场情况与租赁人群为已采原文', () => {
    expect([...RESERVE_HOUSING_TRUSTEESHIP_MARKET_OPTIONS]).toEqual([
      '商业核心',
      '学校周边',
      '医院周边',
      '旅游周边',
      '较偏区域',
    ]);
    expect([...RESERVE_HOUSING_TRUSTEESHIP_TENANT_OPTIONS]).toEqual([
      '不限',
      '上班族',
      '学生族',
      '住家',
      '娱乐行业',
    ]);
    expect([...RESERVE_HOUSING_TRUSTEESHIP_YEAR_SHORTCUTS]).toEqual(['3年', '5年']);
  });

  it('钥匙取值未采到：只显示备注原文与待采集说明，不导出钥匙枚举', () => {
    expect(RESERVE_HOUSING_KEY_MEANING_PENDING).toContain('待采集');
    const html = renderForm();
    expect(html.includes('钥匙类型')).toBe(false);
    expect(html.includes('钥匙编号')).toBe(false);
    expect(html.includes('门禁卡')).toBe(false);
  });

  it('列表自定义可勾选列按采集原文十项，且只作用于当前用户', () => {
    expect(RESERVE_HOUSING_LIST_CUSTOMIZE_COLUMNS.map((c) => c.label)).toEqual([
      '装修情况',
      '业主姓氏',
      '来源渠道',
      '业务员',
      '录入日期',
      '盘源',
      '录入人',
      '跟进人',
      '钥匙',
      '商圈',
    ]);
    expect(RESERVE_HOUSING_LIST_CUSTOMIZE_PROMPT).toBe(
      '请勾选需要显示列 本处的列表自定义设置后只针对自己有效，不会影响到其他人',
    );
  });
});

describe('储备房源金额脱敏展示口径', () => {
  const shielded: ReserveHousingRow = {
    id: '00000000-0000-4000-8000-000000000001',
    storeId: STORES[0].id,
    storeName: '测试-勿用 示例门店A',
    businessType: 'WHOLE',
    plateType: 'PRIVATE',
    auditStatus: 'PENDING',
    propertyAddress: '测试-勿用 小区A',
    ownerSurname: '测试-勿用 张三',
    ownerPhoneMasked: '138****0000',
    sourceChannelCode: 'walk_in',
    renovationState: null,
    expectedPrice: '***',
    followUpAt: null,
  };

  it('无权查看时底价保持星号占位，不当成 0 也不当空', () => {
    expect(shielded.expectedPrice).toBe('***');
  });

  it('编辑回显遇到星号占位时，请求体不带 expectedPrice（B1）', () => {
    expect(shielded.expectedPrice).toBe(REDACTED_MONEY);

    const form: ReserveHousingFormState = {
      ...createEmptyReserveHousingForm(STORES[0].id, MEMBERS[0].id),
      propertyAddress: '测试-勿用 小区A',
      expectedPrice: '',
    };
    const body = buildReserveHousingFormBody(
      { form, businessType: 'WHOLE', plateType: 'PRIVATE', mode: 'edit' },
      { expectedPriceUnchanged: true },
    );
    expect(Object.keys(body)).toEqual(expect.not.arrayContaining(['expectedPrice']));
    // 同一个请求体仍然会带其他改动过的字段
    expect(body.propertyAddress).toBe('测试-勿用 小区A');
  });

  it('有权看价的人主动清空底价时，请求体带 expectedPrice: null', () => {
    const form: ReserveHousingFormState = {
      ...createEmptyReserveHousingForm(STORES[0].id, MEMBERS[0].id),
      propertyAddress: '测试-勿用 小区A',
      expectedPrice: '',
    };
    const body = buildReserveHousingFormBody(
      { form, businessType: 'WHOLE', plateType: 'PRIVATE', mode: 'edit' },
      { expectedPriceUnchanged: false },
    );
    expect(body.expectedPrice).toBeNull();
  });

  it('编辑请求体不带表单没有输入框的 areaName / businessAreaName', () => {
    const form: ReserveHousingFormState = {
      ...createEmptyReserveHousingForm(STORES[0].id, MEMBERS[0].id),
      propertyAddress: '测试-勿用 小区A',
      expectedPrice: '1800',
    };
    const body = buildReserveHousingFormBody({ form, businessType: 'WHOLE', plateType: 'PRIVATE', mode: 'edit' });
    expect(Object.keys(body)).toEqual(expect.not.arrayContaining(['areaName']));
    expect(Object.keys(body)).toEqual(expect.not.arrayContaining(['businessAreaName']));
  });

  it('图表形态待采集的说明文案存在', () => {
    expect(RESERVE_HOUSING_CHART_FORM_PENDING).toBe('图表形态待采集，当前用表格 + 数字');
  });
});

describe('储备房源页结构：两个页签、五个工具、右侧四面板', () => {
  it('渲染出「全部房源 | 我的房源」两个页签，默认选中全部房源', () => {
    const html = renderTab();
    expect(html.includes('role="tablist"')).toBe(true);
    expect(html.includes('全部房源')).toBe(true);
    expect(html.includes('我的房源')).toBe(true);
    const allTab = html.slice(html.indexOf('全部房源') - 200, html.indexOf('全部房源'));
    const mineTab = html.slice(html.indexOf('我的房源') - 200, html.indexOf('我的房源'));
    expect(allTab.includes('aria-selected="true"')).toBe(true);
    expect(mineTab.includes('aria-selected="false"')).toBe(true);
  });

  it('五个工具按钮都在：偏好设置、列表自定义、操作日志、使用说明、导出房源', () => {
    const html = renderTab();
    const tools: Array<[string, string]> = [
      ['偏好设置', '偏好设置'],
      ['列表自定义', '列表自定义'],
      ['操作日志', '操作日志'],
      ['使用说明', '使用说明'],
      ['导出房源', '导出房源'],
    ];
    const missing = tools.filter(([, label]) => !html.includes(`>${label}`) && !html.includes(label)).map(([k]) => k);
    expect(missing).toEqual([]);
    // 待采集的两个按钮带标注，不能假装已接入
    expect(html.includes('待采集')).toBe(true);
  });

  it('右侧栏四个面板都在，且标注图表形态待采集', () => {
    const html = renderTab();
    expect(html.includes('aria-label="储备房源右侧分析栏"')).toBe(true);
    const missing = [
      '房源增量分析（全部房源）',
      '当前员工录入分析',
      '本月录入房源排名分析',
      '跟进信息',
    ].filter((title) => !html.includes(title));
    expect(missing).toEqual([]);
    expect(html.includes(RESERVE_HOUSING_CHART_FORM_PENDING)).toBe(true);
  });

  it('空态渲染「暂无数据」原文', () => {
    const html = renderTab();
    expect(html.includes(RESERVE_HOUSING_EMPTY_TEXT)).toBe(true);
  });

  it('右栏本月录入排名按 reserveHousingThisMonthCount 排序取前五，不截综合分总榜', () => {
    const member = (memberId: string, displayName: string, month: number, total: number, score: number) => ({
      memberId,
      displayName,
      storeName: '测试-勿用 门店A',
      reserveHousingCount: total,
      reserveHousingThisMonthCount: month,
      convertedHousingCount: 0,
      reserveCustomerCount: 0,
      signedCustomerCount: 0,
      formalHousingCount: 0,
      leasedRoomCount: 0,
      score,
    });
    const rankings = {
      summary: {
        totalReserveHousings: 0,
        totalReserveCustomers: 0,
        privateCustomers: 0,
        publicCustomers: 0,
        signedCustomers: 0,
      },
      reserveHousingMonthly: [],
      reserveHousingForCurrentMember: { memberId: 'm0', thisMonthCount: 0, totalCount: 0 },
      rankings: [
        member('m1', '测试-勿用 月度一', 1, 1, 10),
        member('m2', '测试-勿用 月度九', 9, 9, 1),
        member('m3', '测试-勿用 零本月高综合分', 0, 99, 999),
        member('m4', '测试-勿用 月度五', 5, 5, 5),
        member('m5', '测试-勿用 月度三', 3, 3, 3),
        member('m6', '测试-勿用 月度七', 7, 7, 7),
        member('m7', '测试-勿用 月度二', 2, 2, 2),
      ],
    };
    const html = renderTab(rankings);
    expect(html.indexOf('测试-勿用 月度九')).toBeLessThan(html.indexOf('测试-勿用 月度七'));
    expect(html.indexOf('测试-勿用 月度七')).toBeLessThan(html.indexOf('测试-勿用 月度五'));
    expect(html.indexOf('测试-勿用 月度五')).toBeLessThan(html.indexOf('测试-勿用 月度三'));
    expect(html.indexOf('测试-勿用 月度三')).toBeLessThan(html.indexOf('测试-勿用 月度二'));
    // 综合分总榜第一但本月 0 套的人不能挤进「本月前五」。
    expect(html.includes('测试-勿用 零本月高综合分')).toBe(false);
    expect(html.includes('测试-勿用 月度一')).toBe(false);
  });
});

describe('B3 转正式房源：底价被遮蔽时不预填金额', () => {
  const tabSource = readFileSync(path.join(__dirname, 'reserve-housing-tab.tsx'), 'utf8');

  it('转房预填里没有 5000.00 / 4000.00 这类无来源默认值', () => {
    expect(tabSource.includes('5000.00')).toBe(false);
    expect(tabSource.includes('4000.00')).toBe(false);
  });

  it('遮蔽时不预填挂牌月租与房东底价，并给留空提示', () => {
    const convertBlock = tabSource.slice(
      tabSource.indexOf("aria-label=\"转正挂牌月租\""),
      tabSource.indexOf('确认转正式房源'),
    );
    expect(convertBlock.includes('无权查看，留空沿用原底价')).toBe(true);
    // 有权看价时收房底价必填；遮蔽时 required={!convertPriceHidden}
    expect(convertBlock.includes('required={!convertPriceHidden}')).toBe(true);
  });
});

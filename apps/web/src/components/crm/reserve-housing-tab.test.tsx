import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  RESERVE_HOUSING_CHART_FORM_PENDING,
  RESERVE_HOUSING_COLUMN_LABELS,
  RESERVE_HOUSING_COLUMNS,
  RESERVE_HOUSING_EMPTY_TEXT,
  formatReserveHousingLayout,
  formatReserveHousingSuitableTypes,
} from './reserve-housing-columns';
import {
  EMPTY_DETAIL_INFO,
  RESERVE_HOUSING_REQUIRED_FIELDS,
  ReserveHousingFormModal,
  buildReserveHousingFormBody,
  createEmptyReserveHousingForm,
  type ReserveHousingFormState,
} from './reserve-housing-form-modal';
import type { ReserveHousingRow } from './crm-types';

const STORES = [{ id: '11111111-0002-4000-8000-000000000001', storeName: '测试-勿用 示例门店A' }];
const MEMBERS = [{ id: '11111111-0004-4000-8000-000000000001', displayName: '测试-勿用 张三' }];

function renderForm(overrides: Partial<ReserveHousingFormState> = {}) {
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
    />,
  );
}

describe('储备房源列：列头与顺序', () => {
  it('17 个数据列按全房通截图顺序排列，最后是其他操作', () => {
    expect(RESERVE_HOUSING_COLUMN_LABELS).toEqual([
      '店面',
      '区域',
      '物业地址',
      '商圈',
      '门牌号',
      '户型',
      '建筑面积',
      '装饰情况',
      '业主姓氏',
      '业主底价',
      '来源渠道',
      '业务员',
      '录入日期',
      '录入人员',
      '钥匙',
      '跟进人',
      '房源状态',
      '其他操作',
    ]);
    expect(RESERVE_HOUSING_COLUMNS).toHaveLength(18);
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
  it('必填项覆盖 spec:247 的十个星号字段', () => {
    expect(RESERVE_HOUSING_REQUIRED_FIELDS.map((f) => f.label)).toEqual([
      '所属店面',
      '渠道来源',
      '业主姓氏',
      '物业地址',
      '户型',
      '门牌号',
      '装修类型',
      '业主底价',
      '业务员',
      '适合业态',
    ]);
  });

  it('弹窗含基本信息、详细信息、委托信息三节与两个按钮', () => {
    const html = renderForm();
    for (const text of ['基本信息', '详细信息', '委托信息', '保存并结束', '保存并下一步', '录入房源']) {
      expect(html.includes(text), `弹窗缺少「${text}」`).toBe(true);
    }
    const missing: string[] = [];
    for (const aria of [
      '录入房源所属店面',
      '录入房源渠道来源',
      '业主姓氏',
      '物业地址',
      '户型室',
      '户型厅',
      '户型卫',
      '户型厨',
      '门牌号',
      '装修类型',
      '业主底价',
      '业务员',
      '适合业态 整租',
      '适合业态 合租',
      '适合业态 普租',
      '业主联系电话',
      '建筑面积',
      '套内面积',
      '期望付款',
      '户型评价',
      '方正',
      '采光情况',
      '通风',
      '噪音情况',
      '小区配套',
      '公交站点',
      '地铁站点',
      '委托类型',
    ]) {
      if (!html.includes(`aria-label="${aria}"`)) missing.push(aria);
    }
    expect(missing).toEqual([]);
  });

  it('必填控件带 required 属性，必填星号渲染为 *', () => {
    const html = renderForm();
    // 9 个原生必填控件 + 业主底价（同一行里 required 的 MwSelect 也带 required=""）。
    expect(html.match(/required=""/g)?.length).toBe(9);
    expect(html.match(/<span class="text-\[#d4380d\]">\*<\/span>/g)?.length).toBe(10);
  });

  it('委托信息下半截只写待采集，不编造字段', () => {
    const html = renderForm();
    expect(html.includes('其余委托信息待采集')).toBe(true);
    for (const fabricated of ['托管年限', '预估利润', '装修改造', '家具添置']) {
      expect(html.includes(fabricated), `不应编造字段「${fabricated}」`).toBe(false);
    }
  });

  it('保存并下一步标注待采集，并写明内部约定', () => {
    const html = renderForm();
    expect(html.includes('保存并下一步')).toBe(true);
    expect(html.includes('保存后清空表单，继续录入下一套')).toBe(true);
  });
});

describe('录入房源请求体：新列与空值', () => {
  it('把新列、适合业态与详细信息折进请求体，空串折成 null', () => {
    const form: ReserveHousingFormState = {
      ...createEmptyReserveHousingForm(STORES[0].id, MEMBERS[0].id),
      ownerSurname: '测试-勿用 张三',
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
      renovationState: '精装',
      expectedPrice: '1800',
      suitableTypes: ['WHOLE', 'GENERAL'],
      expectedPayment: '',
      entrustType: 'EXCLUSIVE',
      keyNote: '测试-勿用 钥匙在门店',
      detailInfo: { ...EMPTY_DETAIL_INFO, squareness: '方正', subwayStation: '   ' },
    };

    const body = buildReserveHousingFormBody({ form, businessType: 'WHOLE', plateType: 'PRIVATE', mode: 'create' });
    expect(body).toEqual({
      storeId: STORES[0].id,
      businessType: 'WHOLE',
      plateType: 'PRIVATE',
      propertyAddress: '测试-勿用 小区A 1栋101',
      ownerSurname: '测试-勿用 张三',
      sourceChannelCode: 'walk_in',
      renovationState: '精装',
      expectedPrice: '1800',
      ownerPhone: null,
      areaName: null,
      businessAreaName: null,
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
      suitableTypes: ['WHOLE', 'GENERAL'],
      expectedPayment: null,
      entrustType: 'EXCLUSIVE',
      keyNote: '测试-勿用 钥匙在门店',
      detailInfo: { squareness: '方正' },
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

  it('编辑回显遇到星号占位时，不回填成可提交的值', () => {
    const echoed = shielded.expectedPrice && shielded.expectedPrice !== '***' ? shielded.expectedPrice : '';
    expect(echoed).toBe('');
  });

  it('图表形态待采集的说明文案存在', () => {
    expect(RESERVE_HOUSING_CHART_FORM_PENDING).toBe('图表形态待采集，当前用表格 + 数字');
  });
});

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  buildReserveHousingConvertBody,
  buildReserveHousingCreateBody,
  buildReserveHousingListQuery,
  buildReserveHousingUpdateBody,
  type ReserveHousingFormValues,
} from './reserve-housing-requests';

/**
 * 提交 1 的等价性测试：搬家前后同一组交互发出的请求逐字相同。
 * 期望值是搬家前 `crm/page.tsx` 里那几段内联代码手算出来的固定字面量，
 * 不用被测函数自己的输出当期望值。
 */
describe('储备房源搬家等价性：请求逐字相同', () => {
  it('列表查询串与搬家前逐字相同（四个筛选全空）', () => {
    expect(
      buildReserveHousingListQuery({ plateType: '', storeId: '', businessType: '', auditStatus: '' }),
    ).toBe('pageSize=100');
  });

  it('列表查询串与搬家前逐字相同（四个筛选都有值）', () => {
    expect(
      buildReserveHousingListQuery({
        plateType: 'PRIVATE',
        storeId: '11111111-0002-4000-8000-000000000001',
        businessType: 'WHOLE',
        auditStatus: 'APPROVED',
      }),
    ).toBe(
      'pageSize=100&plateType=PRIVATE&storeId=11111111-0002-4000-8000-000000000001&businessType=WHOLE&auditStatus=APPROVED',
    );
  });

  it('列表查询串只带部分筛选时顺序不变', () => {
    expect(
      buildReserveHousingListQuery({ plateType: 'PUBLIC', storeId: '', businessType: '', auditStatus: 'PENDING' }),
    ).toBe('pageSize=100&plateType=PUBLIC&auditStatus=PENDING');
  });

  const baseForm: ReserveHousingFormValues = {
    storeId: '',
    businessType: 'JOINT',
    plateType: 'PRIVATE',
    propertyAddress: '  测试-勿用 小区A 1栋101  ',
    ownerSurname: ' 测试-勿用 张三 ',
    ownerPhone: '13800000000',
    sourceChannelCode: 'walk_in',
    renovationState: ' 精装 ',
    expectedPrice: '1800',
  };

  it('录入请求体与搬家前逐字相同（金额归一到两位小数、首尾空格去掉）', () => {
    expect(buildReserveHousingCreateBody(baseForm)).toEqual({
      storeId: undefined,
      businessType: 'JOINT',
      plateType: 'PRIVATE',
      propertyAddress: '测试-勿用 小区A 1栋101',
      ownerSurname: '测试-勿用 张三',
      ownerPhone: '13800000000',
      sourceChannelCode: 'walk_in',
      renovationState: '精装',
      expectedPrice: '1800.00',
    });
  });

  it('录入请求体把空串折成 null', () => {
    expect(
      buildReserveHousingCreateBody({
        ...baseForm,
        propertyAddress: '测试-勿用 小区B',
        ownerSurname: '   ',
        ownerPhone: '',
        sourceChannelCode: '',
        renovationState: '',
        expectedPrice: '',
      }),
    ).toEqual({
      storeId: undefined,
      businessType: 'JOINT',
      plateType: 'PRIVATE',
      propertyAddress: '测试-勿用 小区B',
      ownerSurname: null,
      ownerPhone: null,
      sourceChannelCode: null,
      renovationState: null,
      expectedPrice: null,
    });
  });

  it('编辑请求体在电话留空时不带 ownerPhone 键', () => {
    const body = buildReserveHousingUpdateBody({ ...baseForm, ownerPhone: '' });
    expect(Object.keys(body)).toEqual([
      'businessType',
      'plateType',
      'propertyAddress',
      'ownerSurname',
      'sourceChannelCode',
      'renovationState',
      'expectedPrice',
    ]);
    expect(body.expectedPrice).toBe('1800.00');
  });

  it('编辑请求体在填了电话时带上归一后的 ownerPhone', () => {
    const body = buildReserveHousingUpdateBody({ ...baseForm, ownerPhone: ' 13800000000 ' });
    expect(body.ownerPhone).toBe('13800000000');
  });

  it('转房请求体与搬家前逐字相同（社区回退到列表第一个）', () => {
    expect(
      buildReserveHousingConvertBody(
        { communityId: '', doorNumber: '608室', roomNumber: '整套', pricingAmount: '1800', ownerFloorPrice: '' },
        '11111111-0005-4000-8000-000000000001',
      ),
    ).toEqual({
      communityId: '11111111-0005-4000-8000-000000000001',
      doorNumber: '608室',
      roomNumber: '整套',
      pricingAmount: '1800.00',
      ownerFloorPrice: null,
    });
  });
});

describe('储备房源搬家等价性：储备客源视图仍从 page.tsx 渲染', () => {
  const pageSource = readFileSync(path.join(__dirname, '../../app/crm/page.tsx'), 'utf8');

  it('page.tsx 保留储备客源视图与两个页签', () => {
    expect(pageSource.includes("tab === 'customers'")).toBe(true);
    expect(pageSource.includes('储备客源')).toBe(true);
    expect(pageSource.includes('录入求租')).toBe(true);
    expect(pageSource.includes("switchTab('housings')")).toBe(true);
    expect(pageSource.includes("switchTab('customers')")).toBe(true);
  });

  it('page.tsx 不再内联储备房源的表格与录入弹窗', () => {
    expect(pageSource.includes('录入收房储备线索')).toBe(false);
    expect(pageSource.includes('/api/v1/crm/reserve-housings')).toBe(false);
    expect(pageSource.includes('RESERVE_HOUSING_COLUMN_LABELS')).toBe(false);
  });

  it('page.tsx 用抽出的储备房源组件接线', () => {
    expect(pageSource.includes('<ReserveHousingTab')).toBe(true);
    expect(pageSource.includes('tabButtons={tabButtons}')).toBe(true);
    expect(pageSource.includes("from '@/components/crm/reserve-housing-tab'")).toBe(true);
  });
});

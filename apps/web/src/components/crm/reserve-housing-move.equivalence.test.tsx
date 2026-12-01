import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  buildBatchSalesmanBody,
  buildReserveHousingConvertBody,
  buildReserveHousingListQuery,
} from './reserve-housing-requests';
import {
  buildReserveHousingFormBody,
  createEmptyReserveHousingForm,
  type ReserveHousingFormState,
} from './reserve-housing-form-modal';

const STORE_ID = '11111111-0002-4000-8000-000000000001';
const MEMBER_ID = '11111111-0004-4000-8000-000000000001';

function form(overrides: Partial<ReserveHousingFormState> = {}): ReserveHousingFormState {
  return {
    ...createEmptyReserveHousingForm(STORE_ID, MEMBER_ID),
    propertyAddress: '  测试-勿用 小区A 1栋101  ',
    ownerSurname: ' 测试-勿用 张三 ',
    ownerPhone: '13800000000',
    renovationState: ' 精装 ',
    expectedPrice: '1800',
    ...overrides,
  };
}

/**
 * 搬家等价性：请求串与请求体与搬家前逐字相同。期望值是搬家前 `crm/page.tsx`
 * 里那段内联代码手算出来的固定字面量，全部打在实际被页面调用的函数上。
 */
describe('储备房源搬家等价性：请求逐字相同', () => {
  it('列表查询串与搬家前逐字相同（四个筛选全空、不含我的房源）', () => {
    expect(
      buildReserveHousingListQuery({ plateType: '', storeId: '', businessType: '', auditStatus: '' }),
    ).toBe('pageSize=100');
  });

  it('列表查询串与搬家前逐字相同（四个筛选都有值）', () => {
    expect(
      buildReserveHousingListQuery({
        plateType: 'PRIVATE',
        storeId: STORE_ID,
        businessType: 'WHOLE',
        auditStatus: 'APPROVED',
      }),
    ).toBe(`pageSize=100&plateType=PRIVATE&storeId=${STORE_ID}&businessType=WHOLE&auditStatus=APPROVED`);
  });

  it('列表查询串只带部分筛选时顺序不变', () => {
    expect(
      buildReserveHousingListQuery({ plateType: 'PUBLIC', storeId: '', businessType: '', auditStatus: 'PENDING' }),
    ).toBe('pageSize=100&plateType=PUBLIC&auditStatus=PENDING');
  });

  it('「我的房源」页签折算成 onlyMine=true，其余条件顺序不变', () => {
    expect(
      buildReserveHousingListQuery({
        plateType: '',
        storeId: '',
        businessType: '',
        auditStatus: '',
        groupId: '',
        doorNumber: '',
        onlyMine: true,
      }),
    ).toBe('pageSize=100&onlyMine=true');
  });

  it('录入请求体字段口径：提交金额不经 normalizeMoneyInput，由服务端 decimalMoneySchema 归一成两位小数', () => {
    expect(
      buildReserveHousingFormBody({ form: form(), businessType: 'JOINT', plateType: 'PRIVATE', mode: 'create' }),
    ).toEqual({
      storeId: STORE_ID,
      businessType: 'JOINT',
      plateType: 'PRIVATE',
      salesmanMemberId: MEMBER_ID,
      propertyAddress: '测试-勿用 小区A 1栋101',
      ownerSurname: '测试-勿用 张三',
      sourceChannelCode: null,
      renovationState: '精装',
      expectedPrice: '1800',
      doorNumber: null,
      layoutRooms: 1,
      layoutHalls: 0,
      layoutBaths: 0,
      layoutKitchens: 0,
      buildingArea: null,
      innerArea: null,
      buildingNo: null,
      floorNo: null,
      unitNo: null,
      suitableTypes: null,
      expectedPayment: null,
      entrustType: 'NON_EXCLUSIVE',
      keyNote: null,
      ownerSalutation: null,
      detailInfo: null,
      trusteeshipInfo: null,
      remark: null,
      ownerPhone: '13800000000',
    });
  });

  it('新建默认非独家；编辑历史空值仍可保留为空', () => {
    const created = buildReserveHousingFormBody({
      form: form(),
      businessType: 'JOINT',
      plateType: 'PRIVATE',
      mode: 'create',
    });
    expect(created.entrustType).toBe('NON_EXCLUSIVE');

    const edited = buildReserveHousingFormBody({
      form: form({ entrustType: '' }),
      businessType: 'JOINT',
      plateType: 'PRIVATE',
      mode: 'edit',
    });
    expect(edited.entrustType).toBeNull();
  });

  it('报价筛选只提交完整金额，逐字输入中间态不进入查询串', () => {
    const base = { plateType: '', storeId: '', businessType: '', auditStatus: '' };
    expect(buildReserveHousingListQuery({ ...base, priceMin: '.' })).toBe('pageSize=100');
    expect(buildReserveHousingListQuery({ ...base, priceMax: '12.' })).toBe('pageSize=100');
    expect(buildReserveHousingListQuery({ ...base, priceMin: '1..2' })).toBe('pageSize=100');
    expect(buildReserveHousingListQuery({ ...base, priceMin: 'abc' })).toBe('pageSize=100');
    expect(buildReserveHousingListQuery({ ...base, priceMin: '1200', priceMax: '0.5' })).toBe(
      'pageSize=100&priceMin=1200&priceMax=0.5',
    );
  });

  it('录入请求体把空串折成 null', () => {
    expect(
      buildReserveHousingFormBody({
        form: form({
          propertyAddress: '测试-勿用 小区B',
          ownerSurname: '   ',
          ownerPhone: '',
          sourceChannelCode: '',
          renovationState: '',
          expectedPrice: '',
        }),
        businessType: 'JOINT',
        plateType: 'PRIVATE',
        mode: 'create',
      }),
    ).toMatchObject({
      storeId: STORE_ID,
      propertyAddress: '测试-勿用 小区B',
      ownerSurname: null,
      ownerPhone: null,
      sourceChannelCode: null,
      renovationState: null,
      expectedPrice: null,
    });
  });

  it('编辑请求体在电话留空时不带 ownerPhone 键', () => {
    const body = buildReserveHousingFormBody({
      form: form({ ownerPhone: '' }),
      businessType: 'JOINT',
      plateType: 'PRIVATE',
      mode: 'edit',
    });
    expect(Object.keys(body)).toEqual([
      'businessType',
      'plateType',
      'salesmanMemberId',
      'propertyAddress',
      'ownerSurname',
      'sourceChannelCode',
      'renovationState',
      'expectedPrice',
      'doorNumber',
      'layoutRooms',
      'layoutHalls',
      'layoutBaths',
      'layoutKitchens',
      'buildingArea',
      'innerArea',
      'buildingNo',
      'floorNo',
      'unitNo',
      'suitableTypes',
      'expectedPayment',
      'entrustType',
      'keyNote',
      'ownerSalutation',
      'remark',
      'detailInfo',
      'trusteeshipInfo',
    ]);
  });

  it('编辑请求体在填了电话时带上 ownerPhone', () => {
    const body = buildReserveHousingFormBody({
      form: form({ ownerPhone: ' 13800000000 ' }),
      businessType: 'JOINT',
      plateType: 'PRIVATE',
      mode: 'edit',
    });
    expect(body.ownerPhone).toBe('13800000000');
  });

  it('任何模式都不带 areaName / businessAreaName（表单没有这两个输入框）', () => {
    for (const mode of ['create', 'edit'] as const) {
      const body = buildReserveHousingFormBody({ form: form(), businessType: 'WHOLE', plateType: 'PRIVATE', mode });
      expect(Object.keys(body)).toEqual(expect.not.arrayContaining(['areaName']));
      expect(Object.keys(body)).toEqual(expect.not.arrayContaining(['businessAreaName']));
    }
  });

  it('转房请求体：保留已选物业、挂牌金额归一、收房底价留空为 null', () => {
    expect(
      buildReserveHousingConvertBody(
        { communityId: '11111111-0005-4000-8000-000000000001', doorNumber: '608室', roomNumber: '整套', pricingAmount: '1800', ownerFloorPrice: '' },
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

describe('B2 批量修改业务员：房源与客源各打各的接口', () => {
  it('房源请求体固定 RESERVE_HOUSING，并带上勾选的房源 id', () => {
    const body = buildBatchSalesmanBody({
      targetType: 'RESERVE_HOUSING',
      ids: ['housing-1', 'housing-2'],
      newSalesmanMemberId: MEMBER_ID,
    });
    expect(body).toEqual({
      targetType: 'RESERVE_HOUSING',
      ids: ['housing-1', 'housing-2'],
      newSalesmanMemberId: MEMBER_ID,
    });
  });

  it('客源请求体固定 RESERVE_CUSTOMER', () => {
    expect(
      buildBatchSalesmanBody({
        targetType: 'RESERVE_CUSTOMER',
        ids: ['customer-1'],
        newSalesmanMemberId: MEMBER_ID,
        oldSalesmanMemberId: 'old-member',
        newFollowerMemberId: 'new-follower',
      }),
    ).toEqual({
      targetType: 'RESERVE_CUSTOMER',
      ids: ['customer-1'],
      oldSalesmanMemberId: 'old-member',
      newSalesmanMemberId: MEMBER_ID,
      newFollowerMemberId: 'new-follower',
    });
  });

  const tabSource = readFileSync(path.join(__dirname, 'reserve-housing-tab.tsx'), 'utf8');
  const customerTabSource = readFileSync(path.join(__dirname, 'reserve-customer-tab.tsx'), 'utf8');

  it('房源 tab 只提交房源接口，且不看当前页签变量', () => {
    expect(tabSource.includes('/api/v1/crm/reserve-housings/batch-salesman')).toBe(true);
    expect(tabSource.includes("targetType: 'RESERVE_HOUSING'")).toBe(true);
    expect(tabSource.includes('reserve-customers/batch-salesman')).toBe(false);
    const submitFn = tabSource.slice(
      tabSource.indexOf('const submitBatchSalesmanForHousings'),
      tabSource.indexOf('const handleSubmitBatchSalesman'),
    );
    expect(submitFn.includes("tab === 'housings'")).toBe(false);
    expect(submitFn.includes('reserve-customers')).toBe(false);
  });

  it('批量改业务员：客源逻辑在 reserve-customer-tab，不在 page 内联', () => {
    expect(customerTabSource.includes('RESERVE_CUSTOMER_BATCH_SALESMAN_ENDPOINT')).toBe(true);
    expect(customerTabSource.includes('reserve-housings/batch-salesman')).toBe(false);
    const pageSource = readFileSync(path.join(__dirname, '../../app/crm/page.tsx'), 'utf8');
    expect(pageSource.includes('reserve-customers/batch-salesman')).toBe(false);
    expect(pageSource.includes('批量修改储备客源业务员')).toBe(false);
    expect(customerTabSource.includes('批量修改储备客源业务员')).toBe(true);
    expect(customerTabSource.includes("targetType: 'RESERVE_CUSTOMER'")).toBe(true);
    expect(pageSource.includes('<ReserveCustomerTab')).toBe(true);
  });

});

describe('储备房源搬家等价性：page.tsx 只保留页签与共享弹窗', () => {
  const pageSource = readFileSync(path.join(__dirname, '../../app/crm/page.tsx'), 'utf8');

  it('page.tsx 保留两个 CRM 页签切换', () => {
    expect(pageSource.includes("tab === 'customers'")).toBe(true);
    expect(pageSource.includes('储备客源')).toBe(true);
    expect(pageSource.includes("switchTab('housings')")).toBe(true);
    expect(pageSource.includes("switchTab('customers')")).toBe(true);
    expect(pageSource.includes('reserve-customer')).toBe(true);
  });

  it('page.tsx 不再内联储备房源的表格与录入弹窗', () => {
    expect(pageSource.includes('录入收房储备线索')).toBe(false);
    expect(pageSource.includes('/api/v1/crm/reserve-housings?')).toBe(false);
    expect(pageSource.includes('/api/v1/crm/reserve-housings/export')).toBe(false);
    expect(pageSource.includes('/api/v1/crm/reserve-housings/salesmen')).toBe(true);
    expect(pageSource.includes('/api/v1/org/members')).toBe(false);
    expect(pageSource.includes('RESERVE_HOUSING_COLUMN_LABELS')).toBe(false);
    // /salesmen 是唯一例外：page.tsx 不得再出现裸列表 / 详情 PATCH / 导出等路径。
    const reserveHousingUrls = pageSource.match(/\/api\/v1\/crm\/reserve-housings[^\s'"`]*/g) ?? [];
    // /salesmen 是唯一例外：page.tsx 只能出现这一个储备房源 URL，裸路径 / 详情 PATCH 都不允许。
    expect(reserveHousingUrls).toEqual(['/api/v1/crm/reserve-housings/salesmen']);
    expect(reserveHousingUrls.every((url) => url === '/api/v1/crm/reserve-housings/salesmen')).toBe(true);
  });

  it('page.tsx 用抽出的储备房源/客源组件接线', () => {
    expect(pageSource.includes('<ReserveHousingTab')).toBe(true);
    expect(pageSource.includes('<ReserveCustomerTab')).toBe(true);
    expect(pageSource.includes('tabButtons={tabButtons}')).toBe(true);
    expect(pageSource.includes("from '@/components/crm/reserve-housing-tab'")).toBe(true);
    expect(pageSource.includes("from '@/components/crm/reserve-customer-tab'")).toBe(true);
    expect(pageSource.includes('录入求租')).toBe(false);
  });

  it('page.tsx 客源保护规则保存不整包回写拿房审核，规则未加载时禁止保存', () => {
    const start = pageSource.indexOf('const handleSaveCustomerProtectRules');
    const end = pageSource.indexOf('const refreshCrm');
    const saveBlock = pageSource.slice(start, end);
    expect(saveBlock.includes('if (!protectRuleData || !initial)')).toBe(true);
    expect(saveBlock.includes('value !== initial[key as keyof typeof initial]')).toBe(true);
    expect(saveBlock.match(/await apiRequest\(/g)).toEqual(['await apiRequest(']);
    expect(saveBlock.includes("'/api/v1/crm/protect-rules', { method: 'PATCH', body: changes }")).toBe(true);
    expect(saveBlock.includes('/api/v1/crm/protect-rules/reserve-housing-audit')).toBe(false);
    // 不能把整包 customerProtectForm（含拿房审核）直接 PUT 回去。
    expect(saveBlock.includes('...customerProtectForm')).toBe(false);
    expect(saveBlock.includes('disabled={!protectRuleData}')).toBe(false);
    expect(pageSource.includes('disabled={!protectRuleData}')).toBe(true);
  });

  it('page.tsx 写入成功后同时刷新 reserve-housing-filter-summary', () => {
    const start = pageSource.indexOf('const refreshCrm');
    const end = pageSource.indexOf('const switchTab');
    const refreshBlock = pageSource.slice(start, end);
    // 页脚分项与下一次按业务员移交依赖独立摘要，不能只刷新 reserve-housings。
    expect(refreshBlock.includes("['reserve-housing-filter-summary']")).toBe(true);
    expect(refreshBlock.includes("['reserve-housings']")).toBe(true);
  });
});

describe('编辑房源时粘贴了掩码电话', () => {
  it.each(['+86138****0000', '138***0000', '1381234*0000'])('阻止提交 %j', (ownerPhone) => {
    expect(() => buildReserveHousingFormBody({
      form: form({ ownerPhone }), businessType: 'WHOLE', plateType: 'PRIVATE', mode: 'edit',
    })).toThrow('请填写完整的业主电话');
  });
});

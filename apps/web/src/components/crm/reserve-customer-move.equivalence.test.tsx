import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  RESERVE_CUSTOMER_BATCH_SALESMAN_ENDPOINT,
  buildBatchSalesmanBody,
  buildReserveCustomerCreateBody,
  buildReserveCustomerEditBody,
  buildReserveCustomerFollowUpBody,
  buildReserveCustomerInlineFollowUpBody,
  buildReserveCustomerListQuery,
} from './reserve-customer-requests';
import { createEmptyReserveCustomerForm } from './reserve-customer-form-modal';

const STORE_ID = '11111111-0002-4000-8000-000000000001';
const MEMBER_ID = '11111111-0004-4000-8000-000000000001';

/**
 * 搬家等价性：请求串与请求体与搬家前 `crm/page.tsx` 内联逻辑逐字相同。
 */
describe('储备客源搬家等价性：列表查询串', () => {
  it('全空筛选时只有 pageSize=100', () => {
    expect(
      buildReserveCustomerListQuery({
        poolFilter: '',
        storeFilter: '',
        clientStateFilter: '',
        demandTypeFilter: '',
        onlyMineFilter: false,
      }),
    ).toBe('pageSize=100');
  });

  it('全量筛选参数顺序与搬家前相同', () => {
    expect(
      buildReserveCustomerListQuery({
        poolFilter: '1',
        storeFilter: STORE_ID,
        clientStateFilter: 'FOLLOWING',
        demandTypeFilter: 'join_demand',
        onlyMineFilter: true,
      }),
    ).toBe(
      `pageSize=100&publicOrPrivate=1&clientState=FOLLOWING&demandTypeCode=join_demand&onlyMine=true&storeId=${STORE_ID}`,
    );
  });

  it('部分筛选时跳过空字段', () => {
    expect(
      buildReserveCustomerListQuery({
        poolFilter: '2',
        storeFilter: '',
        clientStateFilter: '',
        demandTypeFilter: 'whole_demand',
        onlyMineFilter: false,
      }),
    ).toBe('pageSize=100&publicOrPrivate=2&demandTypeCode=whole_demand');
  });
});

describe('储备客源搬家等价性：录入与编辑请求体', () => {
  it('录入请求体与搬家前字段口径相同', () => {
    const form = {
      ...createEmptyReserveCustomerForm(),
      clientSurname: ' 张 ',
      phone: '13800000001',
      seekRentAddress: ' 朝阳望京 ',
      minMoney: '2000',
      maxMoney: '3500',
    };
    expect(buildReserveCustomerCreateBody(form)).toEqual({
      storeId: undefined,
      clientSurname: '张',
      salutation: '先生',
      phone: '13800000001',
      seekRentAddress: '朝阳望京',
      businessType: 'JOINT',
      demandTypeCode: 'join_demand',
      sourceChannelCode: 'mini_program',
      minMoney: '2000.00',
      maxMoney: '3500.00',
      urgencyLevel: 'HIGH',
      publicOrPrivate: 1,
    });
  });

  it('编辑请求体在电话留空时不带 phone 键', () => {
    const body = buildReserveCustomerEditBody({
      clientSurname: '李',
      salutation: '女士',
      phone: '',
      seekRentAddress: '',
      businessType: 'WHOLE',
      demandTypeCode: 'whole_demand',
      sourceChannelCode: 'mini_program',
      minMoney: '',
      maxMoney: '5000',
      urgencyLevel: 'MEDIUM',
      publicOrPrivate: 2,
    });
    expect(body).toEqual({
      clientSurname: '李',
      salutation: '女士',
      seekRentAddress: null,
      businessType: 'WHOLE',
      minMoney: null,
      maxMoney: '5000.00',
      urgencyLevel: 'MEDIUM',
      publicOrPrivate: 2,
    });
    expect(Object.keys(body)).not.toContain('phone');
  });

  it('跟进弹窗请求体', () => {
    expect(buildReserveCustomerFollowUpBody('BOOKED', ' 已约明晚带看 ')).toEqual({
      clientState: 'BOOKED',
      followUpNow: true,
      followUpNote: '已约明晚带看',
    });
  });

  it('详情内联跟进请求体', () => {
    expect(buildReserveCustomerInlineFollowUpBody('FOLLOWING', '电话回访意向OK')).toEqual({
      clientState: 'FOLLOWING',
      followUpNow: true,
      followUpNote: '电话回访意向OK',
    });
  });
});

describe('储备客源搬家等价性：批量修改业务员', () => {
  it('客源批量接口路径固定', () => {
    expect(RESERVE_CUSTOMER_BATCH_SALESMAN_ENDPOINT).toBe('/api/v1/crm/reserve-customers/batch-salesman');
  });

  it('客源批量请求体 targetType 固定 RESERVE_CUSTOMER', () => {
    expect(
      buildBatchSalesmanBody({
        targetType: 'RESERVE_CUSTOMER',
        ids: ['c-1', 'c-2'],
        newSalesmanMemberId: MEMBER_ID,
        oldSalesmanMemberId: 'old-m',
        newFollowerMemberId: 'f-m',
      }),
    ).toEqual({
      targetType: 'RESERVE_CUSTOMER',
      ids: ['c-1', 'c-2'],
      oldSalesmanMemberId: 'old-m',
      newSalesmanMemberId: MEMBER_ID,
      newFollowerMemberId: 'f-m',
    });
  });

  const tabSource = readFileSync(path.join(__dirname, 'reserve-customer-tab.tsx'), 'utf8');
  const pageSource = readFileSync(path.join(__dirname, '../../app/crm/page.tsx'), 'utf8');

  it('客源 tab 只提交客源批量接口', () => {
    expect(tabSource.includes('RESERVE_CUSTOMER_BATCH_SALESMAN_ENDPOINT')).toBe(true);
    expect(tabSource.includes("targetType: 'RESERVE_CUSTOMER'")).toBe(true);
    expect(tabSource.includes('reserve-housings/batch-salesman')).toBe(false);
  });

  it('page.tsx 接线 ReserveCustomerTab 且不再内联储备客源表格', () => {
    expect(pageSource.includes('<ReserveCustomerTab')).toBe(true);
    expect(pageSource.includes("from '@/components/crm/reserve-customer-tab'")).toBe(true);
    expect(pageSource.includes('录入求租')).toBe(false);
    expect(pageSource.includes('/api/v1/crm/reserve-customers')).toBe(false);
    expect(pageSource.includes("tab === 'customers'")).toBe(true);
    expect(pageSource.includes('reserve-customer')).toBe(true);
  });
});
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  RESERVE_CUSTOMER_BATCH_SALESMAN_ENDPOINT,
  buildBatchSalesmanBody,
} from './reserve-customer-requests';

const MEMBER_ID = '11111111-0004-4000-8000-000000000001';

/** 搬家等价性：批量接口接线仍由 reserve-customer-tab 持有；旧录入请求体由 API「旧请求体仍可录入」用例证明。 */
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
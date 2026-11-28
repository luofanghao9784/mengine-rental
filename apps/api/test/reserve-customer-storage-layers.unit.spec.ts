import { describe, expect, it } from 'vitest';
import {
  CreateReserveCustomerRequestSchema,
  RESERVE_CUSTOMER_PENDING_COLLECT_LABEL,
  UpdateReserveCustomerRequestSchema,
  reserveCustomerCreateHasForbiddenStorage,
  reserveCustomerUpdateForbidsCentralizedTransition,
  reserveCustomerUpdateHasForbiddenStorage,
} from '@mengine/contracts';

const QFT_CREATE_BASE = {
  storeId: '11111111-0001-4000-8000-000000000001',
  clientSurname: '测试',
  salutation: '先生',
  contactType: 'PHONE' as const,
  dataSource: '手动录入',
  phone: '13900000001',
  seekRentAddress: '测试地址',
  rentScope: 'WHOLE' as const,
  layoutRooms: '2室',
  purposeCode: '自住',
  minArea: '30',
  maxArea: '60',
  minMoney: '1000.00',
  maxMoney: '2000.00',
  urgencyLevel: 'MEDIUM' as const,
  publicOrPrivate: 1 as const,
};

describe('储备客源占位与集中校验分层（N21）', () => {
  it('schema 层：录入 purposeCode 为待采集时 safeParse 失败', () => {
    const parsed = CreateReserveCustomerRequestSchema.safeParse({
      ...QFT_CREATE_BASE,
      purposeCode: RESERVE_CUSTOMER_PENDING_COLLECT_LABEL,
    });
    expect(parsed.success).toBe(false);
  });

  it('service 层：录入 purposeCode 为待采集时 reserveCustomerCreateHasForbiddenStorage 为 true', () => {
    const body = { ...QFT_CREATE_BASE, purposeCode: RESERVE_CUSTOMER_PENDING_COLLECT_LABEL };
    expect(reserveCustomerCreateHasForbiddenStorage(body)).toBe(true);
  });

  it('schema 层：编辑 rentScope CENTRALIZED 时 safeParse 失败（MF11b）', () => {
    const parsed = UpdateReserveCustomerRequestSchema.safeParse({ rentScope: 'CENTRALIZED' });
    expect(parsed.success).toBe(false);
  });

  it('service 层：非集中行 businessType CENTRALIZED 时 forbids 为 true', () => {
    expect(reserveCustomerUpdateForbidsCentralizedTransition({ businessType: 'CENTRALIZED' }, 'WHOLE')).toBe(
      true,
    );
  });

  it('service 层：编辑 purposeCode 待采集时 reserveCustomerUpdateHasForbiddenStorage 为 true', () => {
    expect(
      reserveCustomerUpdateHasForbiddenStorage({ purposeCode: RESERVE_CUSTOMER_PENDING_COLLECT_LABEL }),
    ).toBe(true);
  });
});

describe('占位文案 trim / 零宽（N22）', () => {
  const zwsp = `待采集\u200b`;
  const variants = [' 待采集', '待采集 ', zwsp];

  it.each(variants)('service 层录入拒绝变体 %j', (purposeCode) => {
    const body = { ...QFT_CREATE_BASE, purposeCode };
    expect(reserveCustomerCreateHasForbiddenStorage(body)).toBe(true);
  });

  it.each(variants)('schema 层录入拒绝变体 %j', (purposeCode) => {
    const parsed = CreateReserveCustomerRequestSchema.safeParse({ ...QFT_CREATE_BASE, purposeCode });
    expect(parsed.success).toBe(false);
  });
});
import { describe, expect, it, vi } from 'vitest';
import {
  CreateReserveCustomerRequestSchema,
  ERROR_CODES,
  RESERVE_CUSTOMER_PENDING_COLLECT_LABEL,
  UpdateReserveCustomerRequestSchema,
  reserveCustomerCreateHasForbiddenStorage,
  reserveCustomerUpdateForbidsCentralizedTransition,
  reserveCustomerUpdateHasForbiddenStorage,
} from '@mengine/contracts';
import { DEFAULT_VISIBLE_RANGE } from '../src/common/auth.guards';
import type { TenantContext } from '../src/common/tenant.context';
import { CrmService } from '../src/modules/crm/crm.service';

const QFT_CREATE_BASE = {
  storeId: '11111111-0001-4000-8000-000000000001',
  demandKind: 'RENT' as const,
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

const TENANT: TenantContext = {
  companyId: '测试公司',
  userId: '测试用户',
  memberId: '测试成员',
  storeId: QFT_CREATE_BASE.storeId,
  groupId: null,
  positionId: '测试职位',
  cityId: '测试城市',
  sessionId: '测试会话',
  requestId: '测试请求',
  displayName: '测试员工',
  phoneMasked: '000****0000',
  visibleRangePolicy: DEFAULT_VISIBLE_RANGE,
  fieldMaskingConfig: {},
  authCodes: [],
  isSuperManager: false,
  dataRange: 'COMPANY',
};

const STORAGE_ERROR = {
  status: 400,
  errorCode: ERROR_CODES.VALIDATION_ERROR,
  message: '不得写入展示占位文案',
};

describe('储备客源占位与集中校验分层（N21）', () => {
  it('schema 层：录入 purposeCode 为待采集时 safeParse 失败', () => {
    const parsed = CreateReserveCustomerRequestSchema.safeParse({
      ...QFT_CREATE_BASE,
      purposeCode: RESERVE_CUSTOMER_PENDING_COLLECT_LABEL,
    });
    expect(parsed.success).toBe(false);
  });

  it('contracts 辅助函数：录入 purposeCode 为待采集时 reserveCustomerCreateHasForbiddenStorage 为 true', () => {
    const body = { ...QFT_CREATE_BASE, purposeCode: RESERVE_CUSTOMER_PENDING_COLLECT_LABEL };
    expect(reserveCustomerCreateHasForbiddenStorage(body)).toBe(true);
  });

  it('schema 层：编辑 rentScope CENTRALIZED 时 safeParse 失败（MF11b）', () => {
    const parsed = UpdateReserveCustomerRequestSchema.safeParse({ rentScope: 'CENTRALIZED' });
    expect(parsed.success).toBe(false);
  });

  it('contracts 辅助函数：非集中行 businessType CENTRALIZED 时 forbids 为 true', () => {
    expect(reserveCustomerUpdateForbidsCentralizedTransition({ businessType: 'CENTRALIZED' }, 'WHOLE')).toBe(
      true,
    );
  });

  it('contracts 辅助函数：编辑 purposeCode 待采集时 reserveCustomerUpdateHasForbiddenStorage 为 true', () => {
    expect(
      reserveCustomerUpdateHasForbiddenStorage({ purposeCode: RESERVE_CUSTOMER_PENDING_COLLECT_LABEL }),
    ).toBe(true);
  });
});

describe('CrmService 储备客源占位写入守卫（B11）', () => {
  it('录入 purposeCode 为待采集时直接拒绝且不访问数据库', async () => {
    const withTenant = vi.fn(() => {
      throw new Error('占位录入不应访问数据库');
    });
    const service: CrmService = Object.assign(Object.create(CrmService.prototype), { prisma: { withTenant } });

    await expect(service.createReserveCustomer(TENANT, {
      ...QFT_CREATE_BASE,
      purposeCode: RESERVE_CUSTOMER_PENDING_COLLECT_LABEL,
    })).rejects.toMatchObject(STORAGE_ERROR);
    expect(withTenant).not.toHaveBeenCalled();
  });

  it('编辑 purposeCode 为待采集时读取桩记录后直接拒绝且不执行后续查询或写入', async () => {
    const id = '测试储备客源';
    const unexpectedQuery = vi.fn(() => {
      throw new Error('占位编辑不应执行后续数据库操作');
    });
    const findFirst = vi.fn()
      .mockResolvedValueOnce({ id, businessType: 'WHOLE' })
      .mockImplementation(unexpectedQuery);
    const tx = {
      reserveCustomer: { findFirst, update: unexpectedQuery },
      businessRuleConfig: { findUnique: unexpectedQuery },
    };
    const withTenant = vi.fn((_companyId: string, run: (transaction: typeof tx) => Promise<unknown>) => run(tx));
    const service: CrmService = Object.assign(Object.create(CrmService.prototype), { prisma: { withTenant } });

    await expect(service.updateReserveCustomer(TENANT, id, {
      purposeCode: RESERVE_CUSTOMER_PENDING_COLLECT_LABEL,
    })).rejects.toMatchObject(STORAGE_ERROR);
    expect(withTenant).toHaveBeenCalledOnce();
    expect(findFirst).toHaveBeenCalledExactlyOnceWith({ where: { id, deletedAt: null } });
    expect(unexpectedQuery).not.toHaveBeenCalled();
  });
});

describe('占位文案 trim / 零宽（N22）', () => {
  const zwsp = `待采集\u200b`;
  const variants = [' 待采集', '待采集 ', zwsp];

  it.each(variants)('contracts 辅助函数识别录入占位变体 %j', (purposeCode) => {
    const body = { ...QFT_CREATE_BASE, purposeCode };
    expect(reserveCustomerCreateHasForbiddenStorage(body)).toBe(true);
  });

  it.each(variants)('schema 层录入拒绝变体 %j', (purposeCode) => {
    const parsed = CreateReserveCustomerRequestSchema.safeParse({ ...QFT_CREATE_BASE, purposeCode });
    expect(parsed.success).toBe(false);
  });
});

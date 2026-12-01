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
import { decryptPii } from '@mengine/domain-rules';
import { DEFAULT_VISIBLE_RANGE } from '../src/common/auth.guards';
import type { TenantContext } from '../src/common/tenant.context';
import { assertWritablePhone } from '../src/common/zod-validation.pipe';
import { CrmService } from '../src/modules/crm/crm.service';
import { PropertyService } from '../src/modules/property/property.service';
import { invalidPhoneWritebacks, unsupportedPhoneUpdates } from './phone-writeback-cases';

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

const BUY_BASE = {
  ...QFT_CREATE_BASE,
  demandKind: 'BUY' as const,
  sourceChannelCode: '闲鱼',
  buyHouseType: '高层',
  layoutRooms: '2室1厅',
  purposeCode: '投资',
  paymentMethod: '按揭',
};

describe('求购必填字段纯空白（B12）', () => {
  it.each([
    ['客户姓名', { clientSurname: ' ' }],
    ['联系电话', { phone: ' ' }],
    ['求租地址', { seekRentAddress: ' ' }],
    ['客户来源', { sourceChannelCode: ' ' }],
    ['求购房型', { buyHouseType: ' ' }],
    ['客户姓名', { clientSurname: '\u200b' }],
    ['联系电话', { phone: '\u200b' }],
    ['求租地址', { seekRentAddress: '\u200b' }],
    ['客户来源', { sourceChannelCode: '\u200b' }],
    ['求购房型', { buyHouseType: '\u200b' }],
    ['客户姓名', { clientSurname: '\u0085' }],
    ['联系电话', { phone: '\u0085' }],
    ['求租地址', { seekRentAddress: '\u0085' }],
    ['客户来源', { sourceChannelCode: '\u0085' }],
    ['求购房型', { buyHouseType: '\u0085' }],
  ])('%s 纯空白（含零宽空格 / U+0085）与缺省 / 空串一样被 schema 拒绝', (_label, override) => {
    const parsed = CreateReserveCustomerRequestSchema.safeParse({ ...BUY_BASE, ...override });
    expect(parsed.success).toBe(false);
  });

  it.each([
    ['客户姓名', { clientSurname: ' ' }],
    ['联系电话', { phone: ' ' }],
    ['求租地址', { seekRentAddress: ' ' }],
    ['客户来源', { sourceChannelCode: ' ' }],
    ['求购房型', { buyHouseType: ' ' }],
    ['客户姓名', { clientSurname: '\u200b' }],
    ['联系电话', { phone: '\u200b' }],
    ['求租地址', { seekRentAddress: '\u200b' }],
    ['客户来源', { sourceChannelCode: '\u200b' }],
    ['求购房型', { buyHouseType: '\u200b' }],
    ['客户姓名', { clientSurname: '\u0085' }],
    ['联系电话', { phone: '\u0085' }],
    ['求租地址', { seekRentAddress: '\u0085' }],
    ['客户来源', { sourceChannelCode: '\u0085' }],
    ['求购房型', { buyHouseType: '\u0085' }],
  ])('%s 纯空白（含零宽空格 / U+0085）时存储守卫同样为 true', (_label, override) => {
    expect(
      reserveCustomerCreateHasForbiddenStorage(
        { ...BUY_BASE, ...override } as Parameters<typeof reserveCustomerCreateHasForbiddenStorage>[0],
      ),
    ).toBe(true);
  });
});

describe('客源姓名和电话的写回防护与既有存储规则', () => {
  const LEGACY_BASE = {
    storeId: QFT_CREATE_BASE.storeId,
    clientSurname: '测试',
    phone: '13900000001',
    publicOrPrivate: 1 as const,
  };

  it.each(invalidPhoneWritebacks('138****0000'))('共享校验、客源合约与服务均拒绝电话 %j', async (phone) => {
    const withTenant = vi.fn();
    const service: CrmService = Object.assign(Object.create(CrmService.prototype), { prisma: { withTenant } });
    const expectedError = { status: 400, errorCode: ERROR_CODES.VALIDATION_ERROR };
    expect(() => assertWritablePhone(phone)).toThrow(expect.objectContaining(expectedError));
    expect(CreateReserveCustomerRequestSchema.safeParse({ ...QFT_CREATE_BASE, phone }).success).toBe(false);
    expect(CreateReserveCustomerRequestSchema.safeParse({ ...BUY_BASE, phone }).success).toBe(false);
    expect(CreateReserveCustomerRequestSchema.safeParse({ ...LEGACY_BASE, phone }).success).toBe(false);
    expect(UpdateReserveCustomerRequestSchema.safeParse({ phone }).success).toBe(false);
    await expect(service.createReserveCustomer(TENANT, { ...QFT_CREATE_BASE, phone })).rejects.toMatchObject(expectedError);
    await expect(service.updateReserveCustomer(TENANT, 'customer-id', { phone })).rejects.toMatchObject(expectedError);
    expect(withTenant).not.toHaveBeenCalled();
  });

  it.each(['13812340000', '+86 21-12345678', '010-12345678'])('合法电话 %s 保留原格式', (phone) => {
    expect(() => assertWritablePhone(phone)).not.toThrow();
    expect(CreateReserveCustomerRequestSchema.parse({ ...QFT_CREATE_BASE, phone }).phone).toBe(phone);
    expect(CreateReserveCustomerRequestSchema.parse({ ...BUY_BASE, phone }).phone).toBe(phone);
    expect(CreateReserveCustomerRequestSchema.parse({ ...LEGACY_BASE, phone }).phone).toBe(phone);
    expect(UpdateReserveCustomerRequestSchema.parse({ phone }).phone).toBe(phone);
  });

  it.each(unsupportedPhoneUpdates('13812340000'))('编辑拒绝会留在库内的电话不可见字符 %j', async (phone) => {
    const withTenant = vi.fn();
    const service: CrmService = Object.assign(Object.create(CrmService.prototype), { prisma: { withTenant } });
    expect(UpdateReserveCustomerRequestSchema.safeParse({ phone }).success).toBe(false);
    await expect(service.updateReserveCustomer(TENANT, 'customer-id', { phone })).rejects.toMatchObject({
      status: 400,
      errorCode: ERROR_CODES.VALIDATION_ERROR,
    });
    expect(withTenant).not.toHaveBeenCalled();
  });

  it.each(['\u0085', '\u0085\u2002\u2029', '王\u0085', '王***'])('编辑拒绝不安全的客户姓名 %j', async (clientSurname) => {
    const withTenant = vi.fn();
    const service: CrmService = Object.assign(Object.create(CrmService.prototype), { prisma: { withTenant } });
    expect(UpdateReserveCustomerRequestSchema.safeParse({ clientSurname }).success).toBe(false);
    await expect(service.updateReserveCustomer(TENANT, 'customer-id', { clientSurname })).rejects.toMatchObject({
      status: 400,
      errorCode: ERROR_CODES.VALIDATION_ERROR,
    });
    expect(withTenant).not.toHaveBeenCalled();
  });

  it.each(['**** **** **** 1234', '1101****123\u0085'])('电话继续拒绝银行卡及证件掩码 %j', (phone) => {
    expect(() => assertWritablePhone(phone)).toThrow();
    expect(UpdateReserveCustomerRequestSchema.safeParse({ phone }).success).toBe(false);
  });

  it.each([
    ['客户姓名', { clientSurname: ' ' }],
    ['客户姓名', { clientSurname: '      ' }],
    ['客户姓名', { clientSurname: '\u200b' }],
    ['客户姓名', { clientSurname: '\u3000' }],
    ['联系电话', { phone: '      ' }],
    ['联系电话', { phone: '\u200b\u200b\u200b\u200b\u200b\u200b' }],
    ['联系电话', { phone: '\u3000\u3000\u3000\u3000\u3000\u3000' }],
  ])('旧格式创建%s为纯空白 %j 时 schema 与存储守卫都拒绝', (_label, override) => {
    expect(CreateReserveCustomerRequestSchema.safeParse({ ...LEGACY_BASE, ...override }).success).toBe(false);
    expect(reserveCustomerCreateHasForbiddenStorage({ ...LEGACY_BASE, ...override })).toBe(true);
  });

  function createTx(capture: { data?: Record<string, unknown> }) {
    return {
      $executeRaw: vi.fn().mockResolvedValue(1),
      storeFront: { findFirst: vi.fn().mockResolvedValue({ id: QFT_CREATE_BASE.storeId }) },
      storeGroup: { findFirst: vi.fn() },
      companyMember: { findFirst: vi.fn() },
      businessRuleConfig: {
        findUnique: vi.fn().mockResolvedValue({
          rulePayload: { preventDuplicatePhone: true, maxPrivateCustomersPerStaff: 0 },
        }),
      },
      reserveCustomer: {
        findFirst: vi.fn().mockResolvedValue(null),
        count: vi.fn().mockResolvedValue(0),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          capture.data = data;
          return { ...data, store: { storeName: '测试-勿用 门店' } };
        }),
      },
    };
  }

  async function createWithPhone(phone: string): Promise<Record<string, unknown>> {
    const capture: { data?: Record<string, unknown> } = {};
    const tx = createTx(capture);
    const withTenant = vi.fn((_companyId: string, run: (transaction: typeof tx) => Promise<unknown>) => run(tx));
    const service: CrmService = Object.assign(Object.create(CrmService.prototype), { prisma: { withTenant } });
    await service.createReserveCustomer(TENANT, { ...QFT_CREATE_BASE, phone });
    return capture.data!;
  }

  it('尾部零宽 / 全角空白不改变号码哈希、掩码与锁键，第二条同号仍按同一去重键判断', async () => {
    const plain = await createWithPhone('13900000001');
    const zeroWidth = await createWithPhone('13900000001\u200b');
    const fullWidth = await createWithPhone('13900000001\u3000');
    expect(zeroWidth.phoneHash).toBe(plain.phoneHash);
    expect(fullWidth.phoneHash).toBe(plain.phoneHash);
    expect(zeroWidth.phoneMasked).toBe('139****0001');
    expect(fullWidth.phoneMasked).toBe('139****0001');
    expect(zeroWidth.phoneDedupeKey).toBe(plain.phoneDedupeKey);
  });

  it.each([
    ['U+0085 尾部', '13900000001\u0085'],
    ['U+0085 头部', '\u0085' + '13900000001'],
    ['U+0085 内部', '1390000\u00850001'],
    ['U+2007 尾部', '13900000001\u2007'],
    ['U+2028 尾部', '13900000001\u2028'],
    ['U+00A0 尾部', '13900000001\u00a0'],
    ['U+1680 头部', '\u1680' + '13900000001'],
    ['U+202F 尾部', '13900000001\u202f'],
    ['U+205F 尾部', '13900000001\u205f'],
  ])('同号带 %s 等 White_Space 时哈希、密文、掩码与去重键仍一致', async (_label, variant) => {
    const plain = await createWithPhone('13900000001');
    const normalized = await createWithPhone(variant);
    expect(normalized.phoneHash).toBe(plain.phoneHash);
    expect(normalized.phoneDedupeKey).toBe(plain.phoneDedupeKey);
    expect(normalized.phoneMasked).toBe('139****0001');
    expect(decryptPii(normalized.phoneEncrypted as string)).toBe('13900000001');
  });

  it.each(['+86 21-12345678', '010-12345678'])('合法号码 %s 的内部普通空格 / 连字符仍原样落库', async (phone) => {
    const stored = await createWithPhone(phone);
    expect(decryptPii(stored.phoneEncrypted as string)).toBe(phone);
  });

  it('尾部零宽 / 全角空白 / U+0085 不改变姓氏规范化结果', async () => {
    const capture: { data?: Record<string, unknown> } = {};
    const tx = createTx(capture);
    const withTenant = vi.fn((_companyId: string, run: (transaction: typeof tx) => Promise<unknown>) => run(tx));
    const service: CrmService = Object.assign(Object.create(CrmService.prototype), { prisma: { withTenant } });
    await service.createReserveCustomer(TENANT, {
      ...QFT_CREATE_BASE,
      clientSurname: '测试\u200b\u0085\u3000',
    });
    expect(capture.data?.clientSurname).toBe('测试');
  });

  it.each(['138****0000\u200b', '138****0000\u3000', '138****0000 '])(
    '脱敏占位带不可见字符 %j 仍拒绝写回',
    async (phone) => {
      const withTenant = vi.fn(() => {
        throw new Error('掩码写回不应访问数据库');
      });
      const service: CrmService = Object.assign(Object.create(CrmService.prototype), { prisma: { withTenant } });
      await expect(service.createReserveCustomer(TENANT, { ...QFT_CREATE_BASE, phone })).rejects.toMatchObject({
        status: 400,
        errorCode: ERROR_CODES.VALIDATION_ERROR,
        message: '联系电话为脱敏占位，不能写回；请填写完整号码',
      });
      expect(withTenant).not.toHaveBeenCalled();
    },
  );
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
    const rowLock = vi.fn().mockResolvedValue(1);
    const findFirst = vi.fn()
      .mockResolvedValueOnce({ id, businessType: 'WHOLE' })
      .mockImplementation(unexpectedQuery);
    const tx = {
      $executeRaw: rowLock,
      reserveCustomer: { findFirst, update: unexpectedQuery },
      businessRuleConfig: { findUnique: unexpectedQuery },
    };
    const withTenant = vi.fn((_companyId: string, run: (transaction: typeof tx) => Promise<unknown>) => run(tx));
    const service: CrmService = Object.assign(Object.create(CrmService.prototype), { prisma: { withTenant } });

    await expect(service.updateReserveCustomer(TENANT, id, {
      purposeCode: RESERVE_CUSTOMER_PENDING_COLLECT_LABEL,
    })).rejects.toMatchObject(STORAGE_ERROR);
    expect(withTenant).toHaveBeenCalledOnce();
    expect(rowLock).toHaveBeenCalledOnce();
    expect(findFirst).toHaveBeenCalledExactlyOnceWith({ where: { id, deletedAt: null } });
    expect(unexpectedQuery).not.toHaveBeenCalled();
  });
});

describe('求租创建户型 / 旧格式预算 / 编辑联系方式（第 9 批复审）', () => {
  const LEGACY_BASE = {
    storeId: QFT_CREATE_BASE.storeId,
    clientSurname: '测试',
    phone: '13900000001',
    minMoney: '200.00',
    maxMoney: '100.00',
    publicOrPrivate: 1 as const,
  };

  it.each([' ', '\u200b', '2室1厅', '8室9厅'])('求租创建户型 %j 不在已采七个档位内时被 schema 拒绝', (layoutRooms) => {
    const parsed = CreateReserveCustomerRequestSchema.safeParse({ ...QFT_CREATE_BASE, layoutRooms });
    expect(parsed.success).toBe(false);
  });

  it.each(['1室', '2室', '3室', '4室', '5室', '6室', '7室以上'])(
    '求租创建户型 %s 属于已采七个档位，可通过 schema',
    (layoutRooms) => {
      const parsed = CreateReserveCustomerRequestSchema.safeParse({ ...QFT_CREATE_BASE, layoutRooms });
      expect(parsed.success).toBe(true);
    },
  );

  it('旧格式创建下限大于上限时被 schema 拒绝', () => {
    const parsed = CreateReserveCustomerRequestSchema.safeParse(LEGACY_BASE);
    expect(parsed.success).toBe(false);
  });

  it('旧格式创建上下限相等、只提交一侧或未提交预算时仍可通过', () => {
    expect(
      CreateReserveCustomerRequestSchema.safeParse({ ...LEGACY_BASE, minMoney: '100.00', maxMoney: '100.00' }).success,
    ).toBe(true);
    const onlyMin = { ...LEGACY_BASE };
    delete (onlyMin as { maxMoney?: string }).maxMoney;
    expect(CreateReserveCustomerRequestSchema.safeParse(onlyMin).success).toBe(true);
    expect(
      CreateReserveCustomerRequestSchema.safeParse({
        storeId: QFT_CREATE_BASE.storeId,
        clientSurname: '测试',
        phone: '13900000001',
      }).success,
    ).toBe(true);
  });

  it.each([
    ['联系电话', { phone: ' ' }],
    ['联系电话', { phone: '\u200b' }],
    ['客户姓名', { clientSurname: ' ' }],
    ['客户姓名', { clientSurname: '\u200b' }],
  ])('编辑%s为纯空白 %j 时被 schema 拒绝', (_label, override) => {
    expect(UpdateReserveCustomerRequestSchema.safeParse(override).success).toBe(false);
  });

  it('编辑省略联系方式或只改备注时仍可通过，未提交字段不要求补值', () => {
    expect(UpdateReserveCustomerRequestSchema.safeParse({}).success).toBe(true);
    expect(UpdateReserveCustomerRequestSchema.safeParse({ remark: '测试-勿用 只改备注' }).success).toBe(true);
  });
});

describe('防撞单规则读写顺序（第 9 批复审）', () => {
  it('创建先取规则共享锁再读开关；关闭时仍写空去重键', async () => {
    const order: string[] = [];
    const tx = {
      $executeRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const sql = String(strings?.raw?.join('') ?? '');
        order.push(sql.includes('pg_advisory_xact_lock_shared') ? 'policy-lock' : 'unexpected-lock');
        return 1;
      }),
      storeFront: { findFirst: vi.fn().mockResolvedValue({ id: QFT_CREATE_BASE.storeId }) },
      storeGroup: { findFirst: vi.fn() },
      companyMember: { findFirst: vi.fn() },
      businessRuleConfig: {
        findUnique: vi.fn(async () => {
          order.push('policy-read');
          return { rulePayload: { preventDuplicatePhone: false, maxPrivateCustomersPerStaff: 0 } };
        }),
      },
      reserveCustomer: {
        count: vi.fn().mockResolvedValue(0),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          order.push('create');
          return { ...data, store: { storeName: '测试-勿用 门店' } };
        }),
      },
    };
    const withTenant = vi.fn((_companyId: string, run: (transaction: typeof tx) => Promise<unknown>) => run(tx));
    const service: CrmService = Object.assign(Object.create(CrmService.prototype), { prisma: { withTenant } });

    await service.createReserveCustomer(TENANT, { ...QFT_CREATE_BASE });

    expect(order).toEqual(['policy-lock', 'policy-read', 'create']);
    expect(tx.reserveCustomer.create).toHaveBeenCalledOnce();
    expect(tx.reserveCustomer.create.mock.calls[0][0].data.phoneDedupeKey).toBeNull();
  });

  it('改号先取规则共享锁再读开关，再按新号码取号码锁', async () => {
    const order: string[] = [];
    const existing = {
      id: '测试储备客源',
      demandKind: 'RENT',
      businessType: 'WHOLE',
      publicOrPrivate: 1,
      salesmanMemberId: null,
      followerMemberId: null,
      clientSurname: '测试',
      salutation: null,
      phoneMasked: '139****0000',
      clientState: 'FOLLOWING',
      urgencyLevel: 'MEDIUM',
      followUpAt: null,
      followUpLogs: [],
      minArea: null,
      maxArea: null,
      minMoney: null,
      maxMoney: null,
    };
    const tx = {
      $executeRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const sql = String(strings?.raw?.join('') ?? '');
        order.push(
          sql.includes('pg_advisory_xact_lock_shared')
            ? 'policy-lock'
            : sql.includes('pg_advisory_xact_lock(')
              ? 'phone-lock'
              : 'row-lock',
        );
        return 1;
      }),
      reserveCustomer: {
        findFirst: vi.fn()
          .mockResolvedValueOnce(existing)
          .mockResolvedValue(null),
        update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          order.push('update');
          return { ...existing, ...data };
        }),
      },
      businessRuleConfig: {
        findUnique: vi.fn(async () => {
          order.push('policy-read');
          return { rulePayload: { preventDuplicatePhone: true, maxPrivateCustomersPerStaff: 0 } };
        }),
      },
    };
    const withTenant = vi.fn((_companyId: string, run: (transaction: typeof tx) => Promise<unknown>) => run(tx));
    const service: CrmService = Object.assign(Object.create(CrmService.prototype), { prisma: { withTenant } });

    await service.updateReserveCustomer(TENANT, existing.id, { phone: '13900000002' });

    expect(order).toEqual(['row-lock', 'policy-lock', 'policy-read', 'phone-lock', 'update']);
    expect(tx.reserveCustomer.update).toHaveBeenCalledOnce();
  });

  it('修改防撞单规则先取排他锁再写配置', async () => {
    const order: string[] = [];
    const payload = {
      privateProtectDays: 15,
      autoReleasePublicDays: 30,
      maxPrivateCustomersPerStaff: 50,
      reserveHousingRequireAudit: true,
      preventDuplicatePhone: true,
    };
    const tx = {
      $executeRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const sql = String(strings?.raw?.join('') ?? '');
        // 模拟等待数据库授予事务锁。
        await Promise.resolve();
        order.push(
          sql.includes('pg_advisory_xact_lock_shared')
            ? 'unexpected-shared-lock'
            : sql.includes('pg_advisory_xact_lock(')
              ? 'policy-lock'
              : 'unexpected-lock',
        );
        return 1;
      }),
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.raw.join('').replace(/\s+/g, ' ').trim();
        expect(sql).toMatch(/^INSERT INTO "business_rule_configs" /);
        expect(sql).toMatch(/ ON CONFLICT \([^)]+\) DO UPDATE SET /);
        expect(sql).toContain('"rule_payload" = "business_rule_configs"."rule_payload" || EXCLUDED."rule_payload"');
        order.push('raw-upsert');
        return [{ rulePayload: payload }];
      }),
    };
    const withTenant = vi.fn((_companyId: string, run: (transaction: typeof tx) => Promise<unknown>) => run(tx));
    const service: CrmService = Object.assign(Object.create(CrmService.prototype), { prisma: { withTenant } });

    await service.upsertProtectRuleConfig(TENANT, payload);

    expect(order).toEqual(['policy-lock', 'raw-upsert']);
    expect(tx.$queryRaw).toHaveBeenCalledOnce();
  });

  it('通用 PUT /rules/COMPANY/:scopeId 写同一条防撞单规则时先取同一把排他锁', async () => {
    const order: string[] = [];
    const tx = {
      $executeRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const sql = String(strings?.raw?.join('') ?? '');
        order.push(
          sql.includes('pg_advisory_xact_lock_shared')
            ? 'unexpected-shared-lock'
            : sql.includes('pg_advisory_xact_lock(')
              ? 'policy-lock'
              : 'unexpected-lock',
        );
        return 1;
      }),
      businessRuleConfig: {
        upsert: vi.fn(async ({ create }: { create: { rulePayload: unknown } }) => {
          order.push('upsert');
          return { ...create, id: '测试规则' };
        }),
      },
    };
    const withTenant = vi.fn((_companyId: string, run: (transaction: typeof tx) => Promise<unknown>) => run(tx));
    const service: PropertyService = Object.assign(Object.create(PropertyService.prototype), {
      prisma: { withTenant },
    });

    await service.upsertScopedRule(TENANT, 'COMPANY', TENANT.companyId, {
      ruleDomain: 'CRM_PROTECT',
      ruleKey: 'reserve_protect_policy',
      rulePayload: { preventDuplicatePhone: true },
    });

    expect(order).toEqual(['policy-lock', 'upsert']);
  });

  it('通用 rules 入口写其他规则时不误取防撞单排他锁', async () => {
    const executeRaw = vi.fn();
    const tx = {
      $executeRaw: executeRaw,
      businessRuleConfig: {
        upsert: vi.fn(async ({ create }: { create: Record<string, unknown> }) => ({ ...create, id: '测试规则' })),
      },
    };
    const withTenant = vi.fn((_companyId: string, run: (transaction: typeof tx) => Promise<unknown>) => run(tx));
    const service: PropertyService = Object.assign(Object.create(PropertyService.prototype), {
      prisma: { withTenant },
    });

    await service.upsertScopedRule(TENANT, 'COMPANY', TENANT.companyId, {
      ruleDomain: 'CRM_PROTECT',
      ruleKey: 'RBAC_CORE_FIELDS_CONFIG',
      rulePayload: {},
    });

    expect(executeRaw).not.toHaveBeenCalled();
    expect(tx.businessRuleConfig.upsert).toHaveBeenCalledOnce();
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

describe('储备客源编辑姓名中的普通空格', () => {
  it.each(['测试-勿用 张三', '测试-勿用  张三'])('保留姓名中间的普通空格 %j', (clientSurname) => {
    expect(UpdateReserveCustomerRequestSchema.parse({ clientSurname }).clientSurname).toBe(clientSurname);
    expect(reserveCustomerUpdateHasForbiddenStorage({ clientSurname })).toBe(false);
  });

  it.each([
    ' 张三',
    '张三 ',
    '张\u00a0三',
    '张\u3000三',
    '张\u007f三',
    '张\u0001三',
    '张\u2060三',
    '王* *',
  ])('拒绝姓名 %j，服务不进入写入事务', async (clientSurname) => {
    const withTenant = vi.fn();
    const service: CrmService = Object.assign(Object.create(CrmService.prototype), { prisma: { withTenant } });
    expect(UpdateReserveCustomerRequestSchema.safeParse({ clientSurname }).success).toBe(false);
    expect(reserveCustomerUpdateHasForbiddenStorage({ clientSurname })).toBe(true);
    await expect(service.updateReserveCustomer(TENANT, 'customer-id', { clientSurname })).rejects.toMatchObject({
      status: 400,
      errorCode: ERROR_CODES.VALIDATION_ERROR,
    });
    expect(withTenant).not.toHaveBeenCalled();
  });
});

describe('储备客源编辑保护历史原号与姓名掩码', () => {
  it.each([' 13900001234 ', ' 13900011234 ', '13900001234\u2060', '13900011234\u2060'])(
    '业务员提交需要规范化的历史号 %j 时，在查询前返回统一错误',
    async (phone) => {
      const withTenant = vi.fn();
      const service: CrmService = Object.assign(Object.create(CrmService.prototype), { prisma: { withTenant } });
      await expect(service.updateReserveCustomer(TENANT, 'customer-id', { phone })).rejects.toMatchObject({
        status: 400,
        errorCode: ERROR_CODES.VALIDATION_ERROR,
        message: '联系电话含不支持的空白或不可见字符，请重新输入',
      });
      expect(withTenant).not.toHaveBeenCalled();
    },
  );

  it.each(['**** **** **** 1234', '13 ****0000'])('合约拒绝含普通空格的姓名掩码 %j', (clientSurname) => {
    const parsed = UpdateReserveCustomerRequestSchema.safeParse({ clientSurname });
    expect(parsed.error?.issues).toMatchObject([{ path: ['clientSurname'], message: '客户姓名为脱敏占位，不能写回' }]);
    expect(reserveCustomerUpdateHasForbiddenStorage({ clientSurname })).toBe(true);
  });
});

describe('客源写入按掩码字符校验', () => {
  it.each(['****  **** **** 1234', '************1234', '王*明', '王＊明', '王﹡明', '王•明', '王●明'])(
    '拒绝姓名 %j，服务在访问数据库前返回 400',
    async (clientSurname) => {
      const withTenant = vi.fn();
      const service: CrmService = Object.assign(Object.create(CrmService.prototype), { prisma: { withTenant } });
      const expected = { status: 400, errorCode: ERROR_CODES.VALIDATION_ERROR, message: '客户姓名为脱敏占位，不能写回' };
      expect(UpdateReserveCustomerRequestSchema.safeParse({ clientSurname }).success).toBe(false);
      await expect(service.createReserveCustomer(TENANT, { ...QFT_CREATE_BASE, clientSurname })).rejects.toMatchObject(expected);
      await expect(service.updateReserveCustomer(TENANT, 'customer-id', { clientSurname })).rejects.toMatchObject(expected);
      expect(withTenant).not.toHaveBeenCalled();
    },
  );

  it.each(['+86138****0000', '138***0000', '1381234*0000', '138＊0000', '138●0000'])(
    '创建和编辑均拒绝电话 %j',
    (phone) => {
      expect(() => assertWritablePhone(phone)).toThrow('联系电话为脱敏占位');
      expect(CreateReserveCustomerRequestSchema.safeParse({ ...QFT_CREATE_BASE, phone }).success).toBe(false);
      expect(UpdateReserveCustomerRequestSchema.safeParse({ phone }).success).toBe(false);
    },
  );

  it.each(['王 小明', '阿依古丽·买买提'])('真名 %j 原样通过', (clientSurname) => {
    expect(UpdateReserveCustomerRequestSchema.parse({ clientSurname })).toEqual({ clientSurname });
  });

  it('待存电话中仍有掩码时也拒绝写入', () => {
    expect(() => assertWritablePhone('13812340000', '1381234*0000')).toThrow('联系电话为脱敏占位');
  });
});

import { z } from 'zod';
import { isReserveCustomerForbiddenStorageValue } from './reserve-customer-display';
import { BusinessTypeSchema, decimalMoneySchema, uuidSchema } from './schemas';

function rejectForbiddenReserveCustomerStorage(
  entries: ReadonlyArray<readonly [string, string | null | undefined]>,
  ctx: z.RefinementCtx,
) {
  for (const [path, value] of entries) {
    if (value != null && value !== '' && isReserveCustomerForbiddenStorageValue(value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '不得写入展示占位文案',
        path: [path],
      });
    }
  }
}

/** 求租 / 求购 tab 过滤 */
export const RESERVE_CUSTOMER_DEMAND_KIND_VALUES = ['RENT', 'BUY'] as const;
export const ReserveCustomerDemandKindSchema = z.enum(RESERVE_CUSTOMER_DEMAND_KIND_VALUES);

/** 电话 / 微信 / QQ（raw2:37） */
export const RESERVE_CUSTOMER_CONTACT_TYPE_VALUES = ['PHONE', 'WECHAT', 'QQ'] as const;
export const ReserveCustomerContactTypeSchema = z.enum(RESERVE_CUSTOMER_CONTACT_TYPE_VALUES);

/** 客户来源（raw2:37） */
export const RESERVE_CUSTOMER_SOURCE_OPTIONS = [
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
] as const;

/** 称呼（raw2:37） */
export const RESERVE_CUSTOMER_SALUTATION_OPTIONS = [
  '先生',
  '小姐',
  '大哥',
  '女士',
  '叔叔',
  '阿姨',
  '爷爷',
  '奶奶',
] as const;

/** 求租类型：整租 / 合租 / 不限；CENTRALIZED 仅用于旧数据回显与 PATCH，不用于新录入。 */
export const RESERVE_CUSTOMER_RENT_SCOPE_VALUES = ['WHOLE', 'JOINT', 'ANY', 'CENTRALIZED'] as const;
export const ReserveCustomerRentScopeSchema = z.enum(RESERVE_CUSTOMER_RENT_SCOPE_VALUES);

/** 需求户型 1室…6室、7室以上 */
export const RESERVE_CUSTOMER_LAYOUT_ROOM_OPTIONS = [
  '1室',
  '2室',
  '3室',
  '4室',
  '5室',
  '6室',
  '7室以上',
] as const;

/** 旧数据的 demand_type_code 存的是 join_demand 之类旧口径，只有命中户型档位才当作「需求户型」展示。 */
export function asReserveCustomerLayoutRooms(value: string | null | undefined): string | null {
  return value && (RESERVE_CUSTOMER_LAYOUT_ROOM_OPTIONS as readonly string[]).includes(value) ? value : null;
}

/** 租赁用途（raw2:37） */
export const RESERVE_CUSTOMER_PURPOSE_OPTIONS = [
  '自住',
  '办公',
  '宿舍',
  '库房',
  '开麻将馆',
  '开饭店',
] as const;

const positiveAreaSchema = z
  .union([z.number(), z.string()])
  .transform((v) => (typeof v === 'number' ? String(v) : v.trim()))
  .refine((v) => v === '' || /^\d+(\.\d{1,2})?$/.test(v), '面积格式不正确')
  .refine((v) => v === '' || Number(v) > 0, '面积必须大于 0')
  .transform((v) => {
    if (v === '') return null;
    const [intPart, fracPart = ''] = v.split('.');
    return `${BigInt(intPart)}.${fracPart.padEnd(2, '0')}`;
  })
  .nullable()
  .optional();

const legacyCreateReserveCustomerSchema = z.object({
  storeId: uuidSchema.optional(),
  groupId: uuidSchema.nullable().optional(),
  clientSurname: z.string().min(1).max(64),
  salutation: z.string().max(24).nullable().optional(),
  phone: z.string().min(6).max(32),
  seekRentAddress: z.string().max(255).nullable().optional(),
  businessType: BusinessTypeSchema.nullable().optional(),
  demandTypeCode: z.string().max(64).nullable().optional(),
  purposeCode: z.string().max(64).nullable().optional(),
  sourceChannelCode: z.string().max(64).nullable().optional(),
  minMoney: decimalMoneySchema.nullable().optional(),
  maxMoney: decimalMoneySchema.nullable().optional(),
  urgencyLevel: z.string().max(32).nullable().optional(),
  publicOrPrivate: z.union([z.literal(1), z.literal(2)]).default(1),
})
  .strict()
  .superRefine((data, ctx) => {
    rejectForbiddenReserveCustomerStorage(
      [
        ['purposeCode', data.purposeCode],
        ['sourceChannelCode', data.sourceChannelCode],
        ['demandTypeCode', data.demandTypeCode],
        ['seekRentAddress', data.seekRentAddress],
      ],
      ctx,
    );
  });

const qftCreateReserveCustomerSchema = z
  .object({
    storeId: uuidSchema.optional(),
    groupId: uuidSchema.nullable().optional(),
    demandKind: ReserveCustomerDemandKindSchema.default('RENT'),
    contactType: ReserveCustomerContactTypeSchema.default('PHONE'),
    dataSource: z.string().max(64).nullable().optional(),
    salesmanMemberId: uuidSchema.optional(),
    clientSurname: z.string().min(1).max(64),
    salutation: z.string().max(24).nullable().optional(),
    phone: z.string().min(1).max(64),
    seekRentAddress: z.string().min(1).max(255),
    rentScope: z.enum(['WHOLE', 'JOINT', 'ANY']),
    layoutRooms: z.string().min(1).max(24),
    purposeCode: z.string().max(64),
    minArea: positiveAreaSchema,
    maxArea: positiveAreaSchema,
    minMoney: decimalMoneySchema,
    maxMoney: decimalMoneySchema,
    urgencyLevel: z.enum(['HIGH', 'MEDIUM', 'LOW']).default('MEDIUM'),
    sourceChannelCode: z.string().max(64).nullable().optional(),
    publicOrPrivate: z.union([z.literal(1), z.literal(2)]).default(1),
  })
  .superRefine((data, ctx) => {
    if (data.demandKind === 'BUY') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '求购录入表单待采集，暂不接受 BUY',
        path: ['demandKind'],
      });
    }
    if (data.minArea && data.maxArea && Number(data.minArea) > Number(data.maxArea)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '面积下限不能大于上限', path: ['minArea'] });
    }
    const minM = Number(data.minMoney);
    const maxM = Number(data.maxMoney);
    if (minM > maxM) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '价格下限不能大于上限', path: ['minMoney'] });
    }
    rejectForbiddenReserveCustomerStorage(
      [
        ['purposeCode', data.purposeCode],
        ['sourceChannelCode', data.sourceChannelCode],
        ['layoutRooms', data.layoutRooms],
        ['dataSource', data.dataSource],
        ['seekRentAddress', data.seekRentAddress],
      ],
      ctx,
    );
  });

/** 录入：带 rentScope 走全房通表单；否则走搬家前旧口径（等价测试锁死旧形状）。 */
export const CreateReserveCustomerRequestSchema = z.union([qftCreateReserveCustomerSchema, legacyCreateReserveCustomerSchema]);
export type CreateReserveCustomerRequest = z.infer<typeof CreateReserveCustomerRequestSchema>;

export const UpdateReserveCustomerRequestSchema = z
  .object({
    clientSurname: z.string().min(1).max(64).optional(),
    salutation: z.string().max(24).nullable().optional(),
    phone: z.string().min(1).max(64).optional(),
    seekRentAddress: z.string().max(255).nullable().optional(),
    contactType: ReserveCustomerContactTypeSchema.optional(),
    dataSource: z.string().max(64).nullable().optional(),
    sourceChannelCode: z.string().max(64).nullable().optional(),
    layoutRooms: z.string().max(64).nullable().optional(),
    purposeCode: z.string().max(64).nullable().optional(),
    rentScope: ReserveCustomerRentScopeSchema.optional(),
    minArea: positiveAreaSchema,
    maxArea: positiveAreaSchema,
    businessType: BusinessTypeSchema.nullable().optional(),
    minMoney: decimalMoneySchema.nullable().optional(),
    maxMoney: decimalMoneySchema.nullable().optional(),
    urgencyLevel: z.string().max(32).nullable().optional(),
    clientState: z.enum(['FOLLOWING', 'BOOKED', 'SIGNED', 'LOST']).optional(),
    publicOrPrivate: z.union([z.literal(1), z.literal(2)]).optional(),
    followUpNow: z.boolean().optional(),
    followUpNote: z.string().max(1000).optional(),
  })
  .superRefine((data, ctx) => {
    rejectForbiddenReserveCustomerStorage(
      [
        ['purposeCode', data.purposeCode],
        ['sourceChannelCode', data.sourceChannelCode],
        ['layoutRooms', data.layoutRooms],
        ['dataSource', data.dataSource],
        ['seekRentAddress', data.seekRentAddress],
      ],
      ctx,
    );
    if (data.rentScope === 'CENTRALIZED') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '新编辑不得将求租类型设为集中（旧口径）',
        path: ['rentScope'],
      });
    }
  });

export const RESERVE_CUSTOMER_EXPORT_HEADERS = [
  '店面',
  '客户姓氏',
  '求租位置',
  '求租类型',
  '需求户型',
  '面积区间（m²）',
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
] as const;

export type UpdateReserveCustomerRequest = z.infer<typeof UpdateReserveCustomerRequestSchema>;

export const RESERVE_CUSTOMER_DEFAULT_DATA_SOURCE = '手动录入';

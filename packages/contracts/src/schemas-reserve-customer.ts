import { z } from 'zod';
import { phoneWriteError } from './masked-placeholder';
import {
  isReserveCustomerForbiddenStorageValue,
  normalizeReserveCustomerStorageCompareValue,
} from './reserve-customer-display';
import {
  reserveCustomerPhoneUpdateError,
  reserveCustomerSurnameCreateError,
  reserveCustomerSurnameUpdateError,
} from './reserve-customer-storage-guard';
import { BusinessTypeSchema, nonNegativeMoneySchema, uuidSchema } from './schemas';

/**
 * 必填文本：去零宽字符并 trim 后必须有实际内容，与展示层归一化函数同一口径。
 * 用于求购/求租创建表单的客户姓名、求租地址等必填项。
 */
function requiredReserveCustomerText(maxLength: number, message: string) {
  return z
    .string()
    .min(1)
    .max(maxLength)
    .refine((value) => normalizeReserveCustomerStorageCompareValue(value) !== '', message);
}

function validatePhoneWrite(raw: string, ctx: z.RefinementCtx): void {
  const message = phoneWriteError(raw);
  if (message) ctx.addIssue({ code: z.ZodIssueCode.custom, message });
}

const reserveCustomerPhoneSchema = z.string().max(64).superRefine(validatePhoneWrite);
const reserveCustomerCreateSurnameSchema = z.string().min(1).max(64).superRefine((value, ctx) => {
  const message = reserveCustomerSurnameCreateError(value);
  if (message) ctx.addIssue({ code: z.ZodIssueCode.custom, message });
});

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

/** 求租需求户型 1室…6室、7室以上 */
export const RESERVE_CUSTOMER_LAYOUT_ROOM_OPTIONS = [
  '1室',
  '2室',
  '3室',
  '4室',
  '5室',
  '6室',
  '7室以上',
] as const;

/** 求购需求户型（录入表单） */
export const RESERVE_CUSTOMER_BUY_LAYOUT_ROOM_OPTIONS = [
  '1室0厅',
  '1室1厅',
  '2室1厅',
  '2室2厅',
  '3室2厅',
  '4室2厅',
  '5室以上',
] as const;

/**
 * 求购「更多筛选」需求户型：batch-E 原文「1室1厅」出现两次，按采集原文保留，
 * 不要自行去重。
 */
export const RESERVE_CUSTOMER_BUY_DEMAND_LAYOUT_FILTER_OPTIONS = [
  '全部',
  '1室0厅',
  '1室1厅',
  '1室1厅',
  '2室2厅',
  '3室2厅',
  '4室2厅',
  '5室以上',
] as const;

/** 求购房型（录入表单） */
export const RESERVE_CUSTOMER_BUY_HOUSE_TYPE_OPTIONS = [
  '公寓',
  '高层',
  '洋房',
  '别墅',
  '商铺',
  '写字楼',
] as const;

/** 求购购买用途（录入表单另含「全部」；筛选只列自住 / 投资） */
export const RESERVE_CUSTOMER_BUY_PURPOSE_OPTIONS = ['自住', '投资'] as const;

/** 求购付款方式 */
export const RESERVE_CUSTOMER_PAYMENT_METHOD_OPTIONS = ['皆可', '全款', '按揭'] as const;

/** 求购装修需求：表单采集时未读到，按同页筛选已采四项铺齐。 */
export const RESERVE_CUSTOMER_DECORATION_DEMAND_OPTIONS = [
  '毛坯房',
  '简装房',
  '改装房',
  '精装房',
] as const;

/** 求租装修需求：录入表单按钮三项（筛选用词为精装 / 简装 / 毛坯）。 */
export const RESERVE_CUSTOMER_RENT_DECORATION_DEMAND_OPTIONS = ['精装', '简装', '毛坯'] as const;

/** 求租客户状态（batch-E 9.2 原文）。 */
export const RESERVE_CUSTOMER_RENT_STATE_OPTIONS = [
  { value: 'NOT_RENTED', label: '未租' },
  { value: 'RENTED', label: '已租' },
  { value: 'NOT_RENTING', label: '暂不租' },
  { value: 'CALL_UNANSWERED', label: '电话未接听' },
  { value: 'MOVED_JOINT', label: '转到合租' },
  { value: 'MOVED_WHOLE', label: '转到整租' },
  { value: 'BOOKED', label: '已定' },
  { value: 'MOVED_CENTRALIZED', label: '转到集中' },
] as const;

/** 求购客户状态（batch-E 9.2 原文）。 */
export const RESERVE_CUSTOMER_BUY_STATE_OPTIONS = [
  { value: 'NOT_BOUGHT', label: '未购' },
  { value: 'BOUGHT', label: '已购' },
  { value: 'NOT_BUYING', label: '暂不购' },
  { value: 'CALL_UNANSWERED', label: '电话未接听' },
] as const;

/** 求租 / 求购共用的通用状态：新客户、已约、已租/无效等存量口径。 */
export const RESERVE_CUSTOMER_COMMON_STATE_VALUES = ['FOLLOWING', 'BOOKED', 'LOST'] as const;

/** 求购专属状态（不含 SIGNED；求购签约流程待采集）。 */
const RESERVE_CUSTOMER_BUY_ONLY_STATE_VALUES = ['NOT_BOUGHT', 'BOUGHT', 'NOT_BUYING'] as const;

/** 求租专属状态：BUY 行不得写已租 / 未租 / 转租等求租状态。 */
const RESERVE_CUSTOMER_RENT_ONLY_STATE_VALUES = [
  'NOT_RENTED',
  'RENTED',
  'NOT_RENTING',
  'MOVED_JOINT',
  'MOVED_WHOLE',
  'MOVED_CENTRALIZED',
] as const;

const RESERVE_CUSTOMER_COMMON_STATE_VALUE_SET = new Set<string>(RESERVE_CUSTOMER_COMMON_STATE_VALUES);
const RESERVE_CUSTOMER_BUY_ONLY_STATE_VALUE_SET = new Set<string>(RESERVE_CUSTOMER_BUY_ONLY_STATE_VALUES);
const RESERVE_CUSTOMER_RENT_ONLY_STATE_VALUE_SET = new Set<string>(RESERVE_CUSTOMER_RENT_ONLY_STATE_VALUES);

/**
 * PATCH 客户状态只能写与当前 demandKind 相符的档位。
 * 通用状态两边都可用；SIGNED 只属于求租（求购签约未采集），CALL_UNANSWERED 两边共用。
 */
export function isReserveCustomerStateAllowedForDemandKind(
  value: string | null | undefined,
  demandKind: string | null | undefined,
): boolean {
  if (value == null || value === '') return false;
  if (RESERVE_CUSTOMER_COMMON_STATE_VALUE_SET.has(value)) return true;
  if (value === 'CALL_UNANSWERED') return true;
  if (demandKind === 'BUY') return RESERVE_CUSTOMER_BUY_ONLY_STATE_VALUE_SET.has(value);
  return value === 'SIGNED' || RESERVE_CUSTOMER_RENT_ONLY_STATE_VALUE_SET.has(value);
}

/** 新客户状态码 + 旧数据状态码，编辑 / 跟进 PATCH 共用。 */
export const RESERVE_CUSTOMER_STATE_VALUES = [
  'FOLLOWING',
  'BOOKED',
  'SIGNED',
  'LOST',
  'NOT_RENTED',
  'RENTED',
  'NOT_RENTING',
  'CALL_UNANSWERED',
  'MOVED_JOINT',
  'MOVED_WHOLE',
  'MOVED_CENTRALIZED',
  'NOT_BOUGHT',
  'BOUGHT',
  'NOT_BUYING',
] as const;

export const RESERVE_CUSTOMER_STATE_LABELS: Record<string, string> = {
  FOLLOWING: '有效',
  BOOKED: '已定',
  SIGNED: '我租',
  LOST: '无效',
  NOT_RENTED: '未租',
  RENTED: '已租',
  NOT_RENTING: '暂不租',
  CALL_UNANSWERED: '电话未接听',
  MOVED_JOINT: '转到合租',
  MOVED_WHOLE: '转到整租',
  MOVED_CENTRALIZED: '转到集中',
  NOT_BOUGHT: '未购',
  BOUGHT: '已购',
  NOT_BUYING: '暂不购',
};

/** 旧数据的 demand_type_code 存的是 join_demand 之类旧口径，只有命中户型档位才当作「需求户型」展示。 */
export function asReserveCustomerLayoutRooms(value: string | null | undefined): string | null {
  return value && (RESERVE_CUSTOMER_LAYOUT_ROOM_OPTIONS as readonly string[]).includes(value) ? value : null;
}

/** 求购需求户型命中表内档位才展示，避免把旧口径码当户型。 */
export function asReserveCustomerBuyLayoutRooms(value: string | null | undefined): string | null {
  return value && (RESERVE_CUSTOMER_BUY_LAYOUT_ROOM_OPTIONS as readonly string[]).includes(value) ? value : null;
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
  clientSurname: reserveCustomerCreateSurnameSchema,
  salutation: z.string().max(24).nullable().optional(),
  // 保留原串供服务端匹配旧哈希，长度按实际保存的号码计算。
  phone: z.string().superRefine(validatePhoneWrite).refine((raw) => {
    const length = normalizeReserveCustomerStorageCompareValue(raw).length;
    return length >= 6 && length <= 32;
  }, '联系电话须为 6–32 位'),
  seekRentAddress: z.string().max(255).nullable().optional(),
  businessType: BusinessTypeSchema.nullable().optional(),
  demandTypeCode: z.string().max(64).nullable().optional(),
  purposeCode: z.string().max(64).nullable().optional(),
  sourceChannelCode: z.string().max(64).nullable().optional(),
  minMoney: nonNegativeMoneySchema.nullable().optional(),
  maxMoney: nonNegativeMoneySchema.nullable().optional(),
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
    // 旧格式创建同样只校验本次提交的上下限；未提交一侧或有空值时放行。
    if (data.minMoney != null && data.maxMoney != null && Number(data.minMoney) > Number(data.maxMoney)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '价格下限不能大于上限', path: ['minMoney'] });
    }
  });

const qftCreateReserveCustomerSchema = z
  .object({
    storeId: uuidSchema.optional(),
    groupId: uuidSchema.nullable().optional(),
    demandKind: z.literal('RENT').default('RENT'),
    contactType: ReserveCustomerContactTypeSchema.default('PHONE'),
    dataSource: z.string().max(64).nullable().optional(),
    salesmanMemberId: uuidSchema.optional(),
    clientSurname: reserveCustomerCreateSurnameSchema,
    salutation: z.string().max(24).nullable().optional(),
    phone: reserveCustomerPhoneSchema,
    seekRentAddress: requiredReserveCustomerText(255, '求租地址不能只包含空白字符'),
    rentScope: z.enum(['WHOLE', 'JOINT', 'ANY']),
    layoutRooms: z.string().min(1).max(24),
    purposeCode: z.string().max(64),
    minArea: positiveAreaSchema,
    maxArea: positiveAreaSchema,
    minMoney: nonNegativeMoneySchema,
    maxMoney: nonNegativeMoneySchema,
    urgencyLevel: z.enum(['HIGH', 'MEDIUM', 'LOW']).default('MEDIUM'),
    decorationDemand: z.string().max(32).nullable().optional(),
    remark: z.string().max(300).nullable().optional(),
    sourceChannelCode: z.string().max(64).nullable().optional(),
    publicOrPrivate: z.union([z.literal(1), z.literal(2)]).default(1),
  })
  .superRefine((data, ctx) => {
    if (data.minArea && data.maxArea && Number(data.minArea) > Number(data.maxArea)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '面积下限不能大于上限', path: ['minArea'] });
    }
    const minM = Number(data.minMoney);
    const maxM = Number(data.maxMoney);
    if (minM > maxM) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '价格下限不能大于上限', path: ['minMoney'] });
    }
    if ((RESERVE_CUSTOMER_LAYOUT_ROOM_OPTIONS as readonly string[]).includes(data.layoutRooms) === false) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '求租需求户型不在已采档位内',
        path: ['layoutRooms'],
      });
    }
    rejectForbiddenReserveCustomerStorage(
      [
        ['purposeCode', data.purposeCode],
        ['sourceChannelCode', data.sourceChannelCode],
        ['layoutRooms', data.layoutRooms],
        ['decorationDemand', data.decorationDemand],
        ['dataSource', data.dataSource],
        ['seekRentAddress', data.seekRentAddress],
      ],
      ctx,
    );
  });

/** 录入求购（batch-E 9.2）：求购房型 / 需求户型 / 价格（万元）等字段独立校验。 */
const qftBuyCreateReserveCustomerSchema = z
  .object({
    storeId: uuidSchema.optional(),
    groupId: uuidSchema.nullable().optional(),
    demandKind: z.literal('BUY'),
    contactType: ReserveCustomerContactTypeSchema.default('PHONE'),
    salesmanMemberId: uuidSchema.optional(),
    clientSurname: reserveCustomerCreateSurnameSchema,
    salutation: z.string().max(24).nullable().optional(),
    phone: reserveCustomerPhoneSchema,
    seekRentAddress: requiredReserveCustomerText(255, '求租地址不能只包含空白字符'),
    layoutRooms: z.string().min(1).max(24),
    buyHouseType: z.enum(RESERVE_CUSTOMER_BUY_HOUSE_TYPE_OPTIONS),
    purposeCode: z.enum(RESERVE_CUSTOMER_BUY_PURPOSE_OPTIONS).nullable().optional(),
    paymentMethod: z.enum(RESERVE_CUSTOMER_PAYMENT_METHOD_OPTIONS).nullable().optional(),
    decorationDemand: z.string().max(32).nullable().optional(),
    remark: z.string().max(300).nullable().optional(),
    minArea: positiveAreaSchema,
    maxArea: positiveAreaSchema,
    minMoney: nonNegativeMoneySchema,
    maxMoney: nonNegativeMoneySchema,
    urgencyLevel: z.enum(['HIGH', 'MEDIUM', 'LOW']).default('MEDIUM'),
    /** 原文客户来源必填：缺省 / 空串 / 纯空白（含零宽空格）不得通过。 */
    sourceChannelCode: requiredReserveCustomerText(64, '客户来源不能只包含空白字符'),
    publicOrPrivate: z.union([z.literal(1), z.literal(2)]).default(1),
  })
  .superRefine((data, ctx) => {
    if ((RESERVE_CUSTOMER_BUY_LAYOUT_ROOM_OPTIONS as readonly string[]).includes(data.layoutRooms) === false) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '求购需求户型不在已采档位内',
        path: ['layoutRooms'],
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
        ['buyHouseType', data.buyHouseType],
        ['paymentMethod', data.paymentMethod],
        ['decorationDemand', data.decorationDemand],
        ['seekRentAddress', data.seekRentAddress],
      ],
      ctx,
    );
  });

/** 录入：求租 / 求购走全房通表单；否则走搬家前旧口径（等价测试锁死旧形状）。 */
export const CreateReserveCustomerRequestSchema = z.union([
  qftCreateReserveCustomerSchema,
  qftBuyCreateReserveCustomerSchema,
  legacyCreateReserveCustomerSchema,
]);
export type CreateReserveCustomerRequest = z.infer<typeof CreateReserveCustomerRequestSchema>;

export const UpdateReserveCustomerRequestSchema = z
  .object({
    clientSurname: z.string().max(64).superRefine((raw, ctx) => {
      const message = reserveCustomerSurnameUpdateError(raw);
      if (message) ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    }).optional(),
    salutation: z.string().max(24).nullable().optional(),
    phone: z.string().max(64).superRefine((raw, ctx) => {
      const message = reserveCustomerPhoneUpdateError(raw);
      if (message) ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    }).optional(),
    seekRentAddress: z.string().max(255).nullable().optional(),
    contactType: ReserveCustomerContactTypeSchema.optional(),
    dataSource: z.string().max(64).nullable().optional(),
    sourceChannelCode: z.string().max(64).nullable().optional(),
    layoutRooms: z.string().max(64).nullable().optional(),
    purposeCode: z.string().max(64).nullable().optional(),
    buyHouseType: z.enum(RESERVE_CUSTOMER_BUY_HOUSE_TYPE_OPTIONS).nullable().optional(),
    paymentMethod: z.enum(RESERVE_CUSTOMER_PAYMENT_METHOD_OPTIONS).nullable().optional(),
    decorationDemand: z.string().max(32).nullable().optional(),
    remark: z.string().max(300).nullable().optional(),
    rentScope: ReserveCustomerRentScopeSchema.optional(),
    minArea: positiveAreaSchema,
    maxArea: positiveAreaSchema,
    businessType: BusinessTypeSchema.nullable().optional(),
    minMoney: nonNegativeMoneySchema.nullable().optional(),
    maxMoney: nonNegativeMoneySchema.nullable().optional(),
    urgencyLevel: z.string().max(32).nullable().optional(),
    clientState: z.enum(RESERVE_CUSTOMER_STATE_VALUES).optional(),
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
        ['buyHouseType', data.buyHouseType],
        ['paymentMethod', data.paymentMethod],
        ['decorationDemand', data.decorationDemand],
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
  '面积区间（㎡）',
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

/** 求购导出列头（与求购 tab 列名一致，去掉「其他操作」）。 */
export const RESERVE_CUSTOMER_BUY_EXPORT_HEADERS = [
  '店面',
  '客户姓氏',
  '求购位置',
  '需求户型',
  '求购房型',
  '面积区间（㎡）',
  '价格区间（万元）',
  '客户来源',
  '用途',
  '业务员',
  '着急程度',
  '付款方式',
  '跟进',
  '客户状态',
  '录入人员',
  '登记时间',
] as const;

/** 「我的客源」混合导出：列头不带单位，单元格按行标注元 / 万元。 */
export const RESERVE_CUSTOMER_MIXED_EXPORT_HEADERS = [
  '店面',
  '客户姓氏',
  '求租位置',
  '求租类型',
  '需求户型',
  '面积区间（㎡）',
  '价格区间',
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

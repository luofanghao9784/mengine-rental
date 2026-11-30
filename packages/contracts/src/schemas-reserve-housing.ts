import { z } from 'zod';
import { BusinessTypeSchema, decimalMoneySchema, uuidSchema } from './schemas';

/**
 * 储备房源：全房通列表与录入弹窗（batch-E 9.1，spec:234-257）用到的入参。
 *
 * 新列全部可空，旧数据读出来是 null。金额字段 expectedPrice 是「业主报价」（元/月），
 * 属于房东侧价格，受房东价格开关约束，不可见时由接口返回共用常量 REDACTED_MONEY。
 */

const AREA_TEXT_MAX = 120;
const SHORT_TEXT_MAX = 64;
const LAYOUT_COUNT_MIN = 0;
const LAYOUT_COUNT_MAX = 20;

/** 座幢 / 楼 / 单元 / 门牌号：全房通没有固定格式，按自由文本存。 */
const optionalShortText = z.string().max(SHORT_TEXT_MAX).nullable().optional();
const optionalAreaText = z.string().max(AREA_TEXT_MAX).nullable().optional();

const layoutCountSchema = z
  .union([z.number().int(), z.string().regex(/^\d{1,2}$/, '户型间数须为 0-20 的整数')])
  .transform((v) => (typeof v === 'number' ? v : Number(v)))
  .refine((v) => v >= LAYOUT_COUNT_MIN && v <= LAYOUT_COUNT_MAX, '户型间数须为 0-20 的整数')
  .nullable()
  .optional();

const positiveAreaSchema = z
  .union([z.number(), z.string()])
  .transform((v) => (typeof v === 'number' ? String(v) : v.trim()))
  .refine((v) => /^\d+(\.\d{1,2})?$/.test(v), '面积格式不正确，请输入有效数字（最多两位小数）')
  .refine((v) => Number(v) > 0, '面积必须大于 0')
  .transform((v) => {
    const [intPart, fracPart = ''] = v.split('.');
    return `${BigInt(intPart)}.${fracPart.padEnd(2, '0')}`;
  })
  .nullable()
  .optional();

/**
 * 适合业态：全房通原文「整租 / 合租 / 普租」。和 BusinessType 三值不是同一套，
 * 所以按原文值存成文本数组，不做枚举映射。界面上是单选，库里沿用数组以兼容旧数据。
 */
export const RESERVE_HOUSING_SUITABLE_TYPE_VALUES = ['WHOLE', 'JOINT', 'GENERAL'] as const;
export const ReserveHousingSuitableTypeSchema = z.enum(RESERVE_HOUSING_SUITABLE_TYPE_VALUES);
const suitableTypesSchema = z.array(ReserveHousingSuitableTypeSchema).max(3).nullable().optional();

/** 委托类型：独家 / 非独家（batch-E 9.1）。其余委托字段未采集，不在这里出现。 */
export const RESERVE_HOUSING_ENTRUST_TYPE_VALUES = ['EXCLUSIVE', 'NON_EXCLUSIVE'] as const;
export const ReserveHousingEntrustTypeSchema = z.enum(RESERVE_HOUSING_ENTRUST_TYPE_VALUES);

/** 称谓：batch-E 原文 8 项，按展示文案原样存，旧数据为空。 */
export const RESERVE_HOUSING_SALUTATION_VALUES = [
  '先生【年轻男性】',
  '小姐【年轻女性】',
  '大哥【30-50岁】',
  '女士【30-50岁】',
  '叔叔【50-70岁】',
  '阿姨【50-70岁】',
  '爷爷【70岁以上】',
  '奶奶【70岁以上】',
] as const;

/**
 * 详细信息（batch-E 9.1）：户型评价、采光情况、噪音情况、小区配套、公交站点、地铁站点。
 * 「方正」是户型评价的选项，不是独立字段；采集原文没有「通风」，故不再保留。
 */
export const RESERVE_HOUSING_DETAIL_INFO_KEYS = [
  'layoutComment',
  'lighting',
  'noise',
  'communityFacilities',
  'busStation',
  'subwayStation',
] as const;

/**
 * 详细信息对象不再 `.strict()`：旧客户端可能还带 `ventilation` / `squareness`
 * 等历史键，直接拒绝会打断老数据编辑。服务端会把这些未展示的存量键原样合并回去。
 */
const detailInfoSchema = z
  .object({
    layoutComment: z.string().max(255).nullable().optional(),
    squareness: z.string().max(64).nullable().optional(),
    lighting: z.string().max(64).nullable().optional(),
    ventilation: z.string().max(64).nullable().optional(),
    noise: z.string().max(64).nullable().optional(),
    communityFacilities: z.string().max(255).nullable().optional(),
    busStation: z.string().max(255).nullable().optional(),
    subwayStation: z.string().max(255).nullable().optional(),
  })
  .passthrough()
  .nullable()
  .optional();

/**
 * 托管信息（batch-E 9.1）。金额、年限、天数都只原样存取与展示，不在前端重算。
 * 旧数据没有这一块，整块可空；未填的键不写进 JSON。
 */
export const RESERVE_HOUSING_TRUSTEESHIP_INFO_KEYS = [
  'renovationCost',
  'furnitureCost',
  'marketSituation',
  'tenantGroup',
  'estimatedProfit',
  'trusteeshipYears',
  'totalRentFreeDays',
  'deposit',
  'evaluationPrice',
] as const;

const trusteeshipInfoSchema = z
  .object({
    renovationCost: z.string().max(SHORT_TEXT_MAX).nullable().optional(),
    furnitureCost: z.string().max(SHORT_TEXT_MAX).nullable().optional(),
    marketSituation: z.string().max(SHORT_TEXT_MAX).nullable().optional(),
    tenantGroup: z.string().max(SHORT_TEXT_MAX).nullable().optional(),
    estimatedProfit: z.string().max(SHORT_TEXT_MAX).nullable().optional(),
    trusteeshipYears: z.string().max(16).nullable().optional(),
    totalRentFreeDays: z.string().max(16).nullable().optional(),
    deposit: z.string().max(SHORT_TEXT_MAX).nullable().optional(),
    evaluationPrice: z.string().max(SHORT_TEXT_MAX).nullable().optional(),
  })
  .strict()
  .nullable()
  .optional();

const reserveHousingQftFieldsShape = {
  areaName: optionalAreaText,
  businessAreaName: optionalAreaText,
  doorNumber: optionalShortText,
  layoutRooms: layoutCountSchema,
  layoutHalls: layoutCountSchema,
  layoutBaths: layoutCountSchema,
  layoutKitchens: layoutCountSchema,
  buildingArea: positiveAreaSchema,
  innerArea: positiveAreaSchema,
  buildingNo: optionalShortText,
  floorNo: optionalShortText,
  unitNo: optionalShortText,
  suitableTypes: suitableTypesSchema,
  expectedPayment: z.string().max(SHORT_TEXT_MAX).nullable().optional(),
  entrustType: ReserveHousingEntrustTypeSchema.nullable().optional(),
  keyNote: z.string().max(255).nullable().optional(),
  ownerSalutation: z.string().max(24).nullable().optional(),
  detailInfo: detailInfoSchema,
  trusteeshipInfo: trusteeshipInfoSchema,
  remark: z.string().max(2000).nullable().optional(),
  /** 房源状态取值未在列表行读到，保留可空列供后续接入，不自造枚举映射。 */
  housingStatus: z.string().max(32).nullable().optional(),
};

export const ReserveHousingQftFieldsSchema = z.object(reserveHousingQftFieldsShape);

export const CreateReserveHousingRequestSchema = z.object({
  propertyCommunityId: uuidSchema.optional(),
  storeId: uuidSchema.optional(),
  groupId: uuidSchema.nullable().optional(),
  businessType: BusinessTypeSchema,
  plateType: z.enum(['PRIVATE', 'PUBLIC']).default('PRIVATE'),
  propertyAddress: z.string().min(2).max(255),
  ownerSurname: z.string().max(64).nullable().optional(),
  ownerPhone: z.string().max(32).nullable().optional(),
  sourceChannelCode: z.string().max(64).nullable().optional(),
  renovationState: z.string().max(64).nullable().optional(),
  expectedPrice: decimalMoneySchema.nullable().optional(),
  /** 业务员：不传时沿用当前登录人；传了必须落库，不能忽略。 */
  salesmanMemberId: uuidSchema.nullable().optional(),
  ...reserveHousingQftFieldsShape,
});

export const UpdateReserveHousingRequestSchema = z.object({
  propertyCommunityId: uuidSchema.nullable().optional(),
  businessType: BusinessTypeSchema.optional(),
  propertyAddress: z.string().min(2).max(255).optional(),
  ownerSurname: z.string().max(64).nullable().optional(),
  ownerPhone: z.string().max(32).nullable().optional(),
  sourceChannelCode: z.string().max(64).nullable().optional(),
  renovationState: z.string().max(64).nullable().optional(),
  expectedPrice: decimalMoneySchema.nullable().optional(),
  plateType: z.enum(['PRIVATE', 'PUBLIC']).optional(),
  followUpNow: z.boolean().optional(),
  followUpNote: z.string().max(1000).optional(),
  salesmanMemberId: uuidSchema.nullable().optional(),
  ...reserveHousingQftFieldsShape,
});

/**
 * 储备房源偏好设置只写「拿房审核」这一个键。服务端按键合并，绝不能拿整包
 * CRM_PROTECT / reserve_protect_policy 覆盖另一位管理员刚改的规则。
 */
export const UpdateReserveHousingAuditRuleSchema = z.object({
  reserveHousingRequireAudit: z.boolean(),
});

export type CreateReserveHousingRequest = z.infer<typeof CreateReserveHousingRequestSchema>;
export type UpdateReserveHousingRequest = z.infer<typeof UpdateReserveHousingRequestSchema>;
export type ReserveHousingQftFields = z.infer<typeof ReserveHousingQftFieldsSchema>;

import { z } from 'zod';
import { BusinessTypeSchema, decimalMoneySchema, uuidSchema } from './schemas';

/**
 * 储备房源：全房通列表与录入弹窗（spec:234-257）用到的入参。
 *
 * 新列全部可空，旧数据读出来是 null。金额字段 expectedPrice 是「业主底价」（元/月），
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
 * 所以按原文值存成文本数组，不做枚举映射。
 */
export const RESERVE_HOUSING_SUITABLE_TYPE_VALUES = ['WHOLE', 'JOINT', 'GENERAL'] as const;
export const ReserveHousingSuitableTypeSchema = z.enum(RESERVE_HOUSING_SUITABLE_TYPE_VALUES);
const suitableTypesSchema = z.array(ReserveHousingSuitableTypeSchema).max(3).nullable().optional();

/** 委托类型：独家 / 非独家（spec:251）。下半截字段待采集，不在这里出现。 */
export const RESERVE_HOUSING_ENTRUST_TYPE_VALUES = ['EXCLUSIVE', 'NON_EXCLUSIVE'] as const;
export const ReserveHousingEntrustTypeSchema = z.enum(RESERVE_HOUSING_ENTRUST_TYPE_VALUES);

/**
 * 详细信息（spec:249）：户型评价、方正、采光情况、通风、噪音情况、小区配套、公交站点、地铁站点。
 * 选项待与全房通核对，先按自由文本存。未采集的键不写进 JSON。
 */
export const RESERVE_HOUSING_DETAIL_INFO_KEYS = [
  'layoutComment',
  'squareness',
  'lighting',
  'ventilation',
  'noise',
  'communityFacilities',
  'busStation',
  'subwayStation',
] as const;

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
  detailInfo: detailInfoSchema,
};

export const ReserveHousingQftFieldsSchema = z.object(reserveHousingQftFieldsShape);

export const CreateReserveHousingRequestSchema = z.object({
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
  ...reserveHousingQftFieldsShape,
});

export const UpdateReserveHousingRequestSchema = z.object({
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
  ...reserveHousingQftFieldsShape,
});

export type CreateReserveHousingRequest = z.infer<typeof CreateReserveHousingRequestSchema>;
export type UpdateReserveHousingRequest = z.infer<typeof UpdateReserveHousingRequestSchema>;
export type ReserveHousingQftFields = z.infer<typeof ReserveHousingQftFieldsSchema>;

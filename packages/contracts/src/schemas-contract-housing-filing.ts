import { z } from 'zod';

/**
 * 住建备案（SKU-298 / #466 第二段）的唯一窄接口载荷。
 *
 * 接口只有 `GET|PATCH /api/v1/contracts/:contractId/housing-filing` 两条：
 * - 状态转换只接受下列六个动作，`expectedVersion` 必填，按版本条件提交；
 * - 受理日 / 终审日是上海自然日 `YYYY-MM-DD`，由服务端再判「不晚于当前上海自然日」；
 * - 客户端不得夹带合同 ID、企业 ID 或操作人字段：所有对象都是 strict，多余键直接 400。
 */

export const HOUSING_FILING_FLAG_KEY = 'CONTRACT_HOUSING_FILING';
export const HousingFilingSettingSchema = z.object({ enabled: z.boolean() }).strict();
export type HousingFilingSetting = z.infer<typeof HousingFilingSettingSchema>;

export function isHousingFilingFlagOn(setting: { valueType: string; flagValue: string } | null | undefined): boolean {
  return setting?.valueType === 'BOOLEAN' && setting.flagValue === 'ON';
}

export const HOUSING_FILING_STATUSES = [
  'PENDING_ENTRY',
  'ENTERED',
  'FINAL_REVIEW',
  'FILED',
  'FINAL_REJECTED',
] as const;
export const HousingFilingStatusSchema = z.enum(HOUSING_FILING_STATUSES);
export type HousingFilingStatus = z.infer<typeof HousingFilingStatusSchema>;

export const HOUSING_FILING_RESULTS = ['TERMINATE_CONTRACT', 'RESUBMIT_MATERIALS'] as const;
export const HousingFilingResultSchema = z.enum(HOUSING_FILING_RESULTS);
export type HousingFilingResult = z.infer<typeof HousingFilingResultSchema>;

export const HOUSING_FILING_ACTIONS = [
  'MARK_ENTERED',
  'SUBMIT_FINAL_REVIEW',
  'MARK_FILED',
  'REJECT_FINAL_REVIEW',
  'TERMINATE_CONTRACT',
  'RESUBMIT_MATERIALS',
] as const;
export type HousingFilingAction = (typeof HOUSING_FILING_ACTIONS)[number];

/**
 * 业务日：只接受真实存在的 `YYYY-MM-DD`（含闰年判断）。「不晚于上海今天」由服务端在
 * 事务内用同一份 `Asia/Shanghai` 日历判断，前端不能替代。
 */
export const HousingFilingBusinessDaySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '备案业务日期须为 YYYY-MM-DD')
  .refine((value) => {
    const [year, month, day] = value.split('-').map(Number);
    if (year < 1900 || year > 9999) return false;
    const parsed = new Date(Date.UTC(year, month - 1, day));
    return (
      parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day
    );
  }, '备案业务日期不是有效日历日');

const expectedVersion = z
  .number({ invalid_type_error: '备案版本必须为正整数' })
  .int('备案版本必须为正整数')
  .min(1)
  .max(2_147_483_647);

const reasonSchema = z.string().trim().min(1, '拒绝原因不能为空').max(500, '拒绝原因过长');

export const HousingFilingPatchSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('MARK_ENTERED'), expectedVersion, acceptedOn: HousingFilingBusinessDaySchema }).strict(),
  z.object({ action: z.literal('SUBMIT_FINAL_REVIEW'), expectedVersion }).strict(),
  z.object({ action: z.literal('MARK_FILED'), expectedVersion, finalReviewedOn: HousingFilingBusinessDaySchema }).strict(),
  z
    .object({
      action: z.literal('REJECT_FINAL_REVIEW'),
      expectedVersion,
      finalReviewedOn: HousingFilingBusinessDaySchema,
      reason: reasonSchema.optional(),
    })
    .strict(),
  z.object({ action: z.literal('TERMINATE_CONTRACT'), expectedVersion }).strict(),
  z.object({ action: z.literal('RESUBMIT_MATERIALS'), expectedVersion, acceptedOn: HousingFilingBusinessDaySchema }).strict(),
]);
export type HousingFilingPatch = z.infer<typeof HousingFilingPatchSchema>;

export const HousingFilingQuerySchema = z
  .object({
    pageSize: z.coerce.number().int().min(1).max(50).optional().default(20),
    cursor: z.string().uuid('流水游标无效').optional(),
  })
  .strict();
export type HousingFilingQuery = z.infer<typeof HousingFilingQuerySchema>;

/** 流水只回状态、结果、业务日、备注和最小操作人显示信息，不带账号资料或金额。 */
export const HousingFilingEventViewSchema = z.object({
  id: z.string().uuid(),
  fromStatus: HousingFilingStatusSchema,
  toStatus: HousingFilingStatusSchema,
  finalReviewResult: HousingFilingResultSchema.nullable(),
  note: z.string().nullable(),
  acceptedOn: z.string(),
  finalReviewedOn: z.string().nullable(),
  occurredAt: z.string(),
  operatorDisplayName: z.string().nullable(),
  operatorRemoved: z.boolean(),
});
export type HousingFilingEventView = z.infer<typeof HousingFilingEventViewSchema>;

export const HousingFilingViewSchema = z.object({
  enabled: z.boolean(),
  filing: z
    .object({
      status: HousingFilingStatusSchema,
      version: z.number().int(),
      acceptedOn: z.string().nullable(),
      finalReviewedOn: z.string().nullable(),
      filedAt: z.string().nullable(),
      finalReviewResult: HousingFilingResultSchema.nullable(),
      finalReviewReason: z.string().nullable(),
    })
    .nullable(),
  /** 当前身份是否有写入口（后端动作集 + 操作范围）；只辅助展示，不代替写接口鉴权。 */
  canModify: z.boolean(),
  /** 当前状态允许的动作，用于渲染按钮；服务端仍会独立校验。 */
  allowedActions: z.array(z.enum(HOUSING_FILING_ACTIONS)),
  events: z.array(HousingFilingEventViewSchema),
  hasMore: z.boolean(),
  nextCursor: z.string().nullable(),
});
export type HousingFilingView = z.infer<typeof HousingFilingViewSchema>;

export const HousingFilingPatchResponseSchema = z.object({
  status: HousingFilingStatusSchema,
  version: z.number().int(),
});
export type HousingFilingPatchResponse = z.infer<typeof HousingFilingPatchResponseSchema>;
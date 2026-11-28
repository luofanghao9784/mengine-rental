import { z } from 'zod';
import { dateStringSchema, uuidSchema } from './schemas';

/**
 * 待与全房通核对：节假日日历来源未采集。
 * 当前只过滤周末，法定节假日不过滤。
 */
export const PATROL_HOLIDAY_FILTER_MODE = 'WEEKEND_ONLY' as const;

/** 待与全房通核对：房源没有管家时，任务巡房人用这个占位。 */
export const PATROL_UNSET_BUTLER_INSPECTOR = '未设置管家';

export const PatrolPlanModeSchema = z.enum(['BY_HOUSING', 'BY_BUTLER']);
export const PatrolRemindTargetSchema = z.enum(['STORE_MANAGER', 'NONE']);
export const PatrolInspectorSourceSchema = z.enum(['CUSTOM', 'HOUSING_BUTLER']);

const clockSchema = z.string().regex(/^\d{2}:\d{2}$/, '时间格式为 HH:mm');

export const PatrolItemConfigSchema = z.object({
  roomItemPreset: z.string().min(1).max(80).default('日常巡房'),
  publicAreaItemPreset: z.string().max(80).nullable().optional(),
  checklistItems: z
    .array(
      z.object({
        itemName: z.string().min(1).max(120),
        required: z.boolean().default(true),
      }),
    )
    .default([]),
});

export const CreatePatrolPlanSchema = z
  .object({
    planMode: PatrolPlanModeSchema,
    ruleName: z.string().min(1).max(120).optional(),
    businessType: z.enum(['JOINT', 'WHOLE', 'CENTRALIZED']).optional(),
    patrolType: z.enum(['CUSTOM', 'ALL']).default('ALL'),
    roomIds: z.array(uuidSchema).max(200).optional(),
    housingId: uuidSchema.nullable().optional(),
    floorNumber: z.number().int().min(0).max(200).nullable().optional(),
    doorNumber: z.string().max(40).nullable().optional(),
    includeFrozen: z.boolean(),
    storeId: uuidSchema.nullable().optional(),
    butlerMemberId: uuidSchema.optional(),
    inspectorSource: PatrolInspectorSourceSchema.optional(),
    inspectorMemberId: uuidSchema.optional(),
    itemConfig: PatrolItemConfigSchema,
    dateStart: dateStringSchema,
    dateEnd: dateStringSchema,
    skipHolidays: z.boolean(),
    planTimeStart: clockSchema,
    planTimeEnd: clockSchema,
    overdueRemind: PatrolRemindTargetSchema,
    abnormalRemind: PatrolRemindTargetSchema,
  })
  .superRefine((value, ctx) => {
    if (value.dateEnd < value.dateStart) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['dateEnd'],
        message: '计划巡房结束日期不能早于开始日期',
      });
    }
    if (value.planTimeEnd < value.planTimeStart) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['planTimeEnd'],
        message: '计划巡房结束时间不能早于开始时间',
      });
    }
    const spanDays =
      Math.round(
        (Date.parse(`${value.dateEnd}T00:00:00Z`) - Date.parse(`${value.dateStart}T00:00:00Z`)) / 86_400_000,
      ) + 1;
    // 待采集：全房通没有给出日期跨度上限。62 天只用来拦住一次写入过长的区间。
    if (spanDays > 62) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['dateEnd'],
        message: '计划巡房日期跨度不能超过 62 天',
      });
    }
    if (value.planMode === 'BY_HOUSING') {
      if (!value.businessType) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['businessType'],
          message: '按房源创建必须选择业务类型',
        });
      }
      if (!value.inspectorSource) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['inspectorSource'],
          message: '按房源创建必须选择巡房人',
        });
      }
      if (value.inspectorSource === 'CUSTOM' && !value.inspectorMemberId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['inspectorMemberId'],
          message: '自定义巡房人必须选择成员',
        });
      }
      if (value.patrolType === 'CUSTOM' && (!value.roomIds || value.roomIds.length === 0)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['roomIds'],
          message: '自定义选择至少要有一套房源',
        });
      }
    }
    if (value.planMode === 'BY_BUTLER') {
      if (!value.butlerMemberId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['butlerMemberId'],
          message: '按管家创建必须选择巡房管家',
        });
      }
      if (value.inspectorSource || value.inspectorMemberId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['inspectorSource'],
          message: '按管家创建计划没有巡房人字段',
        });
      }
      if (value.patrolType !== 'ALL') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['patrolType'],
          message: '按管家创建的巡房类型是全部房源',
        });
      }
    }
  });

export type CreatePatrolPlanInput = z.infer<typeof CreatePatrolPlanSchema>;

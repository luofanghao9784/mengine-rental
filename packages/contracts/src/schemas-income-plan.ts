import { z } from 'zod';
import { positiveMoneySchema, uuidSchema } from './schemas';

export const IncomePlanDirectionSchema = z.enum(['RECEIVABLE', 'PAYABLE']);
export const IncomePlanPayModeSchema = z.enum(['EVEN', 'IRREGULAR']);
export const IncomePlanAuditStatusSchema = z.enum(['PENDING', 'APPROVED', 'REJECTED']);

export const CreateIncomePlanRequestSchema = z
  .object({
    storeId: uuidSchema,
    planDirection: IncomePlanDirectionSchema,
    kindCode: z.string().min(1).max(120),
    reasonText: z.string().min(1).max(500),
    relatedPartyType: z.enum(['股东', '供应商', '装修公司', '物业', '其他']),
    relatedPartyName: z.string().min(1).max(200),
    totalAmount: positiveMoneySchema,
    periodCount: z.coerce.number().int().min(1).max(600),
    intervalMonths: z.coerce
      .number()
      .refine((n) => [1, 2, 3, 4, 6, 12, 24].includes(n), { message: '缴费间隔不合法' }),
    payMode: IncomePlanPayModeSchema.default('EVEN'),
    firstDueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    remark: z.string().max(500).nullable().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.payMode === 'IRREGULAR') {
      ctx.addIssue({ code: 'custom', message: '按期数不规则缴费待采集，暂未开放', path: ['payMode'] });
    }
  });

export type CreateIncomePlanRequest = z.infer<typeof CreateIncomePlanRequestSchema>;
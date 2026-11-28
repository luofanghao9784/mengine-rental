import { z } from 'zod';

export const ArrearsCategorySchema = z.enum(['OTHER_TO_US', 'US_TO_OTHER', 'INTER_BRANCH']);
export const ArrearsRepaymentFilterSchema = z.enum(['ALL', 'UNPAID', 'SETTLED', 'BAD_DEBT']);
export const ArrearsOverdueTermSchema = z.enum(['ALL', 'OVERDUE', 'NOT_OVERDUE']);
export const ArrearsCounterpartyIdentitySchema = z.enum([
  'TENANT',
  'LANDLORD',
  'SHAREHOLDER',
  'SUPPLIER',
  'DECORATION',
  'PROPERTY',
  'OTHER',
]);

export const ArrearsRecordsQuerySchema = z.object({
  category: ArrearsCategorySchema.default('OTHER_TO_US'),
  repaymentFilter: ArrearsRepaymentFilterSchema.default('ALL'),
  counterpartyIdentity: z.union([ArrearsCounterpartyIdentitySchema, z.literal('')]).optional(),
  overdueTerm: ArrearsOverdueTermSchema.default('ALL'),
  statMonth: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .optional(),
  keyword: z.string().max(120).optional(),
  storeId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export type ArrearsRecordsQuery = z.infer<typeof ArrearsRecordsQuerySchema>;

import { Controller, Get, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { ArrearsRecordsQuerySchema, AUTH_CODES } from '@mengine/contracts';
import { buildQftExcelBuffer, sendExcelReply } from '../../common/excel.util';
import { CurrentTenant, RequirePermission, type TenantContext } from '../../common/tenant.context';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { ArrearsService } from './arrears.service';
@Controller('api/v1/finance')
export class ArrearsController {
  constructor(private readonly arrearsService: ArrearsService) {}

  @Get('arrears-records')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_VIEW)
  listArrearsRecords(
    @CurrentTenant() tenant: TenantContext,
    @Query(new ZodValidationPipe(ArrearsRecordsQuerySchema)) query: ReturnType<typeof ArrearsRecordsQuerySchema.parse>,
  ) {
    return this.arrearsService.listArrearsRecords(tenant, query);
  }

  @Get('arrears-records/export')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_VIEW)
  async exportArrearsRecords(
    @CurrentTenant() tenant: TenantContext,
    @Res() reply: FastifyReply,
    @Query(new ZodValidationPipe(ArrearsRecordsQuerySchema)) query: ReturnType<typeof ArrearsRecordsQuerySchema.parse>,
  ) {
    const pack = await this.arrearsService.exportArrearsRecords(tenant, query);
    const buffer = buildQftExcelBuffer(pack.headers, pack.rows, '第1页');
    await sendExcelReply(reply, pack.filename, buffer);
  }
}

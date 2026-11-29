import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AUTH_CODES, CreateIncomePlanRequestSchema } from '@mengine/contracts';
import { sendExcelReply } from '../../common/excel.util';
import { CurrentTenant, RequirePermission, type TenantContext } from '../../common/tenant.context';
import { ParseOptionalUuidPipe, ZodValidationPipe } from '../../common/zod-validation.pipe';
import { IncomePlanService } from './income-plan.service';

function parsePositiveIntQuery(raw: string | undefined, defaultValue: number): number {
  if (raw === undefined || raw.trim() === '') return defaultValue;
  const parsed = Number(raw.trim());
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : defaultValue;
}

function parseOptionalBooleanQuery(raw: string | undefined): boolean | undefined {
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  return undefined;
}

function parseOptionalDateQuery(raw: string | undefined): string | undefined {
  return raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : undefined;
}

function parseOptionalBusinessType(
  raw: string | undefined,
): 'CENTRALIZED' | 'WHOLE' | 'JOINT' | undefined {
  return raw === 'CENTRALIZED' || raw === 'WHOLE' || raw === 'JOINT' ? raw : undefined;
}

function parseOptionalPeriodStatus(raw: string | undefined): 'UNPAID' | 'PAID' | undefined {
  return raw === 'UNPAID' || raw === 'PAID' ? raw : undefined;
}

@Controller('api/v1/finance/income-plans')
export class IncomePlanController {
  constructor(private readonly incomePlanService: IncomePlanService) {}

  @Get()
  @RequirePermission(AUTH_CODES.FINANCE_BILL_VIEW)
  list(
    @CurrentTenant() tenant: TenantContext,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('storeId', ParseOptionalUuidPipe) storeId?: string,
    @Query('planDirection') planDirection?: string,
    @Query('month') month?: string,
    @Query('keyword') keyword?: string,
    @Query('kindCode') kindCode?: string,
    @Query('reasonText') reasonText?: string,
    @Query('auditStatus') auditStatus?: string,
    @Query('hasHousing') hasHousing?: string,
    @Query('periodStatus') periodStatus?: string,
    @Query('businessType') businessType?: string,
    @Query('areaName') areaName?: string,
    @Query('propertyAddress') propertyAddress?: string,
    @Query('doorNumber') doorNumber?: string,
    @Query('dueDateFrom') dueDateFrom?: string,
    @Query('dueDateTo') dueDateTo?: string,
  ) {
    const dir =
      planDirection === 'RECEIVABLE' || planDirection === 'PAYABLE' ? planDirection : undefined;
    const audit =
      auditStatus === 'PENDING' || auditStatus === 'APPROVED' || auditStatus === 'REJECTED'
        ? auditStatus
        : undefined;
    return this.incomePlanService.listPlans(tenant, {
      page: parsePositiveIntQuery(page, 1),
      pageSize: Math.min(parsePositiveIntQuery(pageSize, 20), 200),
      storeId,
      planDirection: dir,
      month,
      keyword,
      kindCode,
      reasonText,
      auditStatus: audit,
      hasHousing: parseOptionalBooleanQuery(hasHousing),
      periodStatus: parseOptionalPeriodStatus(periodStatus),
      businessType: parseOptionalBusinessType(businessType),
      areaName,
      propertyAddress,
      doorNumber,
      dueDateFrom: parseOptionalDateQuery(dueDateFrom),
      dueDateTo: parseOptionalDateQuery(dueDateTo),
    });
  }

  @Get('export')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_VIEW)
  async exportExcel(
    @CurrentTenant() tenant: TenantContext,
    @Res() reply: FastifyReply,
    @Query('storeId', ParseOptionalUuidPipe) storeId?: string,
    @Query('planDirection') planDirection?: string,
    @Query('month') month?: string,
    @Query('keyword') keyword?: string,
    @Query('kindCode') kindCode?: string,
    @Query('reasonText') reasonText?: string,
    @Query('auditStatus') auditStatus?: string,
  ) {
    const dir =
      planDirection === 'RECEIVABLE' || planDirection === 'PAYABLE' ? planDirection : undefined;
    const audit =
      auditStatus === 'PENDING' || auditStatus === 'APPROVED' || auditStatus === 'REJECTED'
        ? auditStatus
        : undefined;
    const file = await this.incomePlanService.exportPlans(tenant, {
      storeId,
      planDirection: dir,
      month,
      keyword,
      kindCode,
      reasonText,
      auditStatus: audit,
    });
    sendExcelReply(reply, file.filename, file.buffer);
  }

  @Get(':id')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_VIEW)
  getOne(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.incomePlanService.getPlan(tenant, id);
  }

  @Post()
  @RequirePermission(AUTH_CODES.FINANCE_BILL_CREATE)
  create(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateIncomePlanRequestSchema)) body: unknown,
  ) {
    return this.incomePlanService.createPlan(tenant, body as Parameters<IncomePlanService['createPlan']>[1]);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.FINANCE_BILL_CREATE)
  remove(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.incomePlanService.deletePlan(tenant, id);
  }
}

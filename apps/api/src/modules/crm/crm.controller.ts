import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import {
  AUTH_CODES,
  BatchTransferCrmSalesmanSchema,
  ConvertReserveHousingRequestSchema,
  CreateReserveCustomerRequestSchema,
  CreateReserveHousingRequestSchema,
  ERROR_CODES,
  UpdateReserveCustomerRequestSchema,
  UpdateReserveHousingRequestSchema,
  UpsertCrmProtectRuleSchema,
  uuidSchema,
} from '@mengine/contracts';
import { DomainHttpException, paginated } from '../../common/http-envelope';
import { sendExcelReply } from '../../common/excel.util';
import { CurrentTenant, RequirePermission, type TenantContext } from '../../common/tenant.context';
import { ParseOptionalUuidPipe, ZodValidationPipe } from '../../common/zod-validation.pipe';
import { CrmService } from './crm.service';

const BatchCrmSalesmanBodySchema = BatchTransferCrmSalesmanSchema.extend({
  oldSalesmanMemberId: uuidSchema.optional(),
});

@Controller('api/v1/crm')
export class CrmController {
  constructor(private readonly crmService: CrmService) {}

  @Get('reserve-housings')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  async listReserveHousings(
    @CurrentTenant() tenant: TenantContext,
    @Query('plateType') plateType?: string,
    @Query('auditStatus') auditStatus?: string,
    @Query('businessType') businessType?: string,
    @Query('groupId', new ParseOptionalUuidPipe('groupId')) groupId?: string,
    @Query('doorNumber') doorNumber?: string,
    @Query('onlyMine') onlyMine?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('page') pageStr?: string,
    @Query('pageSize') pageSizeStr?: string,
  ) {
    const page = Math.max(1, Number(pageStr || 1));
    const pageSize = Math.min(100, Math.max(1, Number(pageSizeStr || 20)));
    const { items, total } = await this.crmService.listReserveHousings(
      tenant,
      { plateType, auditStatus, businessType, storeId, groupId, doorNumber, onlyMine: onlyMine === 'true' },
      page,
      pageSize,
    );
    return paginated(items, page, pageSize, total);
  }

  /** 导出房源：与列表同口径、同遮蔽，Excel 走 Fastify 直接回二进制。 */
  @Get('reserve-housings/export')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  async exportReserveHousings(
    @CurrentTenant() tenant: TenantContext,
    @Res() reply: FastifyReply,
    @Query('plateType') plateType?: string,
    @Query('auditStatus') auditStatus?: string,
    @Query('businessType') businessType?: string,
    @Query('groupId', new ParseOptionalUuidPipe('groupId')) groupId?: string,
    @Query('doorNumber') doorNumber?: string,
    @Query('onlyMine') onlyMine?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
  ) {
    const buffer = await this.crmService.exportReserveHousingsXlsx(tenant, {
      plateType,
      auditStatus,
      businessType,
      storeId,
      groupId,
      doorNumber,
      onlyMine: onlyMine === 'true',
    });
    sendExcelReply(reply, `储备房源_${new Date().toISOString().slice(0, 10)}.xlsx`, buffer);
  }

  /** 操作日志：只读本模块实体的审计流水。 */
  @Get('reserve-housings/operation-logs')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  async listReserveHousingOperationLogs(
    @CurrentTenant() tenant: TenantContext,
    @Query('page') pageStr?: string,
    @Query('pageSize') pageSizeStr?: string,
  ) {
    const page = Math.max(1, Number(pageStr || 1));
    const pageSize = Math.min(100, Math.max(1, Number(pageSizeStr || 20)));
    const { items, total } = await this.crmService.listReserveHousingOperationLogs(tenant, page, pageSize);
    return paginated(items, page, pageSize, total);
  }

  @Get('reserve-housings/:id')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  getReserveHousing(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.crmService.getReserveHousingDetail(tenant, id);
  }


  @Post('reserve-housings/batch-salesman')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.RESERVE_HOUSING_BATCH_SALEMAN)
  batchTransferReserveHousingSalesman(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(BatchCrmSalesmanBodySchema))
    body: ReturnType<typeof BatchCrmSalesmanBodySchema.parse>,
  ) {
    if (body.targetType !== 'RESERVE_HOUSING') {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'targetType 必须为 RESERVE_HOUSING',
      );
    }
    return this.crmService.batchTransferReserveSalesman(tenant, 'HOUSING', {
      targetType: body.targetType,
      ids: body.ids,
      newSalesmanMemberId: body.newSalesmanMemberId,
      newFollowerMemberId: body.newFollowerMemberId,
      oldSalesmanMemberId: body.oldSalesmanMemberId,
    });
  }

  @Post('reserve-housings')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  createReserveHousing(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateReserveHousingRequestSchema))
    body: ReturnType<typeof CreateReserveHousingRequestSchema.parse>,
  ) {
    return this.crmService.createReserveHousing(tenant, body);
  }

  @Patch('reserve-housings/:id')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  updateReserveHousing(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UpdateReserveHousingRequestSchema))
    body: ReturnType<typeof UpdateReserveHousingRequestSchema.parse>,
  ) {
    return this.crmService.updateReserveHousing(tenant, id, body);
  }

  @Delete('reserve-housings/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  async deleteReserveHousing(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.crmService.deleteReserveHousing(tenant, id);
  }

  @Post('reserve-housings/:id/submit-approval')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  submitApproval(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.crmService.submitReserveHousingApproval(tenant, id);
  }

  @Post('reserve-housings/:id/convert')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  convertReserveHousing(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(ConvertReserveHousingRequestSchema))
    body: ReturnType<typeof ConvertReserveHousingRequestSchema.parse>,
  ) {
    return this.crmService.convertReserveHousing(tenant, id, body);
  }

  @Get('reserve-customers')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  async listReserveCustomers(
    @CurrentTenant() tenant: TenantContext,
    @Query('publicOrPrivate') publicOrPrivateStr?: string,
    @Query('clientState') clientState?: string,
    @Query('urgencyLevel') urgencyLevel?: string,
    @Query('demandTypeCode') demandTypeCode?: string,
    @Query('onlyMine') onlyMine?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('page') pageStr?: string,
    @Query('pageSize') pageSizeStr?: string,
  ) {
    const page = Math.max(1, Number(pageStr || 1));
    const pageSize = Math.min(100, Math.max(1, Number(pageSizeStr || 20)));
    const publicOrPrivate = publicOrPrivateStr ? Number(publicOrPrivateStr) : undefined;
    const { items, total } = await this.crmService.listReserveCustomers(
      tenant,
      {
        publicOrPrivate,
        clientState,
        urgencyLevel,
        demandTypeCode,
        storeId,
        salesmanMemberId: onlyMine === 'true' ? tenant.memberId : undefined,
      },
      page,
      pageSize,
    );
    return paginated(items, page, pageSize, total);
  }

  @Get('rankings')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  getRankings(@CurrentTenant() tenant: TenantContext) {
    return this.crmService.getCrmRankings(tenant);
  }

  @Get('protect-rules')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  getProtectRules(@CurrentTenant() tenant: TenantContext) {
    return this.crmService.getProtectRuleConfig(tenant.companyId);
  }

  @Put('protect-rules')
  @RequirePermission(AUTH_CODES.SYSTEM_RULES_MANAGE)
  upsertProtectRules(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(UpsertCrmProtectRuleSchema))
    body: ReturnType<typeof UpsertCrmProtectRuleSchema.parse>,
  ) {
    return this.crmService.upsertProtectRuleConfig(tenant, body);
  }

  @Post('reserve-customers/batch-salesman')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.RESERVE_BACTH_EDITSALESMAN)
  batchTransferReserveCustomerSalesman(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(BatchCrmSalesmanBodySchema))
    body: ReturnType<typeof BatchCrmSalesmanBodySchema.parse>,
  ) {
    if (body.targetType !== 'RESERVE_CUSTOMER') {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'targetType 必须为 RESERVE_CUSTOMER',
      );
    }
    return this.crmService.batchTransferReserveSalesman(tenant, 'CUSTOMER', {
      targetType: body.targetType,
      ids: body.ids,
      newSalesmanMemberId: body.newSalesmanMemberId,
      newFollowerMemberId: body.newFollowerMemberId,
      oldSalesmanMemberId: body.oldSalesmanMemberId,
    });
  }

  @Post('reserve-customers')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  createReserveCustomer(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateReserveCustomerRequestSchema))
    body: ReturnType<typeof CreateReserveCustomerRequestSchema.parse>,
  ) {
    return this.crmService.createReserveCustomer(tenant, body);
  }

  @Patch('reserve-customers/:id')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  updateReserveCustomer(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UpdateReserveCustomerRequestSchema))
    body: ReturnType<typeof UpdateReserveCustomerRequestSchema.parse>,
  ) {
    return this.crmService.updateReserveCustomer(tenant, id, body);
  }

  @Delete('reserve-customers/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  async deleteReserveCustomer(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.crmService.deleteReserveCustomer(tenant, id);
  }
}

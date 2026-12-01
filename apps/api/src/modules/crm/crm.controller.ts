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

const TransferCandidatesSchema = BatchCrmSalesmanBodySchema.pick({ ids: true, oldSalesmanMemberId: true });

interface ReserveCustomerQuery {
  demandKind?: string;
  purposeCode?: string;
  clientSurname?: string;
  phone?: string;
  onlyMine?: string;
  publicOrPrivate?: string;
  clientState?: string;
  urgencyLevel?: string;
  demandTypeCode?: string;
  salesmanMemberId?: string;
  /** 导出当前列表可见行 ID，逗号分隔；空串表示无可见行。 */
  ids?: string;
}

function requireScalarQueryString(field: string, value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (Array.isArray(value)) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${field} 不能重复出现`,
    );
  }
  if (typeof value !== 'string') {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, `${field} 格式不正确`);
  }
  return value;
}

function parseReserveCustomerExportIds(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || Array.isArray(value)) {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'ids 格式不正确');
  }
  const raw = value.trim();
  if (!raw) return [];
  const ids = raw.split(',').map((id) => id.trim());
  if (ids.some((id) => !uuidSchema.safeParse(id).success)) {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'ids 含非法 UUID');
  }
  return Array.from(new Set(ids));
}

function parseReserveCustomerFilters(query: ReserveCustomerQuery, groupId?: string, storeId?: string) {
  const demandKind = requireScalarQueryString('demandKind', query.demandKind)?.trim().toUpperCase();
  if (demandKind && demandKind !== 'RENT' && demandKind !== 'BUY') {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      'demandKind 只能是 RENT 或 BUY',
    );
  }
  const publicOrPrivateRaw = requireScalarQueryString('publicOrPrivate', query.publicOrPrivate);
  const publicOrPrivate = publicOrPrivateRaw ? Number(publicOrPrivateRaw) : undefined;
  return {
    demandKind,
    purposeCode: requireScalarQueryString('purposeCode', query.purposeCode) || undefined,
    groupId,
    storeId,
    clientSurname: requireScalarQueryString('clientSurname', query.clientSurname) || undefined,
    phone: requireScalarQueryString('phone', query.phone),
    onlyMine: requireScalarQueryString('onlyMine', query.onlyMine) === 'true',
    publicOrPrivate,
    clientState: requireScalarQueryString('clientState', query.clientState) || undefined,
    urgencyLevel: requireScalarQueryString('urgencyLevel', query.urgencyLevel) || undefined,
    demandTypeCode: requireScalarQueryString('demandTypeCode', query.demandTypeCode) || undefined,
    ids: parseReserveCustomerExportIds(query.ids),
  };
}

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
    @Query() query: ReserveCustomerQuery,
    @Query('groupId', new ParseOptionalUuidPipe('groupId')) groupId?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('page') pageStr?: string,
    @Query('pageSize') pageSizeStr?: string,
  ) {
    const page = Math.max(1, Number(pageStr || 1));
    const pageSize = Math.min(100, Math.max(1, Number(pageSizeStr || 20)));
    const { items, total } = await this.crmService.listReserveCustomers(
      tenant,
      parseReserveCustomerFilters(query, groupId, storeId),
      page,
      pageSize,
    );
    return paginated(items, page, pageSize, total);
  }

  /** 导出客源：与列表同口径、同范围，不含电话。 */
  @Get('reserve-customers/export')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  async exportReserveCustomers(
    @CurrentTenant() tenant: TenantContext,
    @Res() reply: FastifyReply,
    @Query() query: ReserveCustomerQuery,
    @Query('groupId', new ParseOptionalUuidPipe('groupId')) groupId?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
  ) {
    const buffer = await this.crmService.exportReserveCustomersXlsx(
      tenant,
      parseReserveCustomerFilters(query, groupId, storeId),
    );
    sendExcelReply(reply, `储备客源_${new Date().toISOString().slice(0, 10)}.xlsx`, buffer);
  }

  @Get('reserve-customers/:id')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  getReserveCustomer(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.crmService.getReserveCustomer(tenant, id);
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

  @Post('reserve-customers/transfer-candidates')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW, AUTH_CODES.RESERVE_BACTH_EDITSALESMAN)
  reserveCustomerTransferCandidates(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(TransferCandidatesSchema)) body: ReturnType<typeof TransferCandidatesSchema.parse>,
  ) {
    return this.crmService.listReserveCustomerTransferCandidates(tenant, body.ids, body.oldSalesmanMemberId);
  }

  @Post('reserve-customers/batch-salesman')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW, AUTH_CODES.RESERVE_BACTH_EDITSALESMAN)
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

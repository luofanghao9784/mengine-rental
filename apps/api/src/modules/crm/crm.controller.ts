import { Body, Controller, Delete, Get, Header, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import {
  AUTH_CODES,
  BatchTransferCrmSalesmanSchema,
  BatchTransferReserveCustomerSalesmanSchema,
  BatchTransferReserveHousingSalesmanSchema,
  ConvertReserveHousingRequestSchema,
  CreateReserveCustomerRequestSchema,
  CreateReserveHousingRequestSchema,
  ERROR_CODES,
  RESERVE_CUSTOMER_EXPORT_COUNT_HEADER,
  RESERVE_CUSTOMER_EXPORT_TRUNCATED_HEADER,
  UpdateReserveCustomerRequestSchema,
  UpdateReserveHousingAuditRuleSchema,
  UpdateReserveHousingRequestSchema,
  UpsertCrmProtectRuleSchema,
  uuidSchema,
} from '@mengine/contracts';
import { DomainHttpException, paginated } from '../../common/http-envelope';
import { sendExcelReply } from '../../common/excel.util';
import { CurrentTenant, RequirePermission, type TenantContext } from '../../common/tenant.context';
import { assertOptionalUuid, ParseOptionalUuidPipe, ZodValidationPipe } from '../../common/zod-validation.pipe';
import { CrmService } from './crm.service';
import type { ReserveCustomerMoreFilterQuery } from './reserve-customer-filters';

const PatchCrmProtectRuleSchema = UpsertCrmProtectRuleSchema.partial();

const BatchCrmSalesmanBodySchema = BatchTransferReserveCustomerSalesmanSchema;
const TransferCandidatesSchema = BatchCrmSalesmanBodySchema.pick({ ids: true, oldSalesmanMemberId: true });

interface ReserveCustomerQuery extends ReserveCustomerMoreFilterQuery {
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
  ids?: string;
  withSummary?: string;
}

interface ReserveHousingQuery {
  plateType?: string;
  auditStatus?: string;
  businessType?: string;
  doorNumber?: string;
  onlyMine?: string;
  renovationState?: string;
  sourceChannelCode?: string;
  ownerPhone?: string;
  areaName?: string;
  propertyAddress?: string;
  salesmanMemberId?: string;
  layout?: string;
  createdFrom?: string;
  createdTo?: string;
  priceMin?: string;
  priceMax?: string;
  housingStatus?: string;
}

interface ReserveHousingOperationLogQuery {
  storeId?: string;
  propertyAddress?: string;
  doorNumber?: string;
  operatedFrom?: string;
  operatedTo?: string;
  action?: string;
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

function parseReserveCustomerListIds(value: unknown): string[] | undefined {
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

function parseReserveHousingFilters(
  query: ReserveHousingQuery,
  groupId?: string,
  storeId?: string,
  memberId?: string,
  propertyCommunityId?: string,
) {
  const q = (value: unknown) => requireScalarQueryString('筛选条件', value)?.trim() || undefined;
  return {
    plateType: q(query.plateType),
    auditStatus: q(query.auditStatus),
    businessType: q(query.businessType),
    storeId,
    groupId,
    doorNumber: q(query.doorNumber),
    onlyMine: requireScalarQueryString('onlyMine', query.onlyMine) === 'true',
    onlyMineMemberId: memberId,
    renovationState: q(query.renovationState),
    sourceChannelCode: q(query.sourceChannelCode),
    ownerPhone: q(query.ownerPhone),
    areaName: q(query.areaName),
    propertyCommunityId,
    propertyAddress: q(query.propertyAddress),
    salesmanMemberId: q(query.salesmanMemberId),
    layout: q(query.layout),
    createdFrom: q(query.createdFrom),
    createdTo: q(query.createdTo),
    priceMin: q(query.priceMin),
    priceMax: q(query.priceMax),
    housingStatus: q(query.housingStatus),
  };
}

function parseReserveHousingOperationLogFilters(query: ReserveHousingOperationLogQuery, storeId?: string) {
  const q = (value: unknown) => requireScalarQueryString('筛选条件', value)?.trim() || undefined;
  return {
    storeId,
    propertyAddress: q(query.propertyAddress),
    doorNumber: q(query.doorNumber),
    operatedFrom: q(query.operatedFrom),
    operatedTo: q(query.operatedTo),
    action: q(query.action),
  };
}
function parseReserveCustomerFilters(query: ReserveCustomerQuery, groupId?: string, storeId?: string) {
  const filter = (field: keyof ReserveCustomerQuery) => requireScalarQueryString(field, query[field]) || undefined;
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
    purposeCode: filter('purposeCode'),
    groupId,
    storeId,
    clientSurname: filter('clientSurname'),
    phone: requireScalarQueryString('phone', query.phone),
    onlyMine: requireScalarQueryString('onlyMine', query.onlyMine) === 'true',
    publicOrPrivate,
    clientState: filter('clientState'),
    urgencyLevel: filter('urgencyLevel'),
    demandTypeCode: filter('demandTypeCode'),
    salesmanMemberId: assertOptionalUuid(filter('salesmanMemberId'), 'salesmanMemberId') ?? undefined,
    decorationDemand: filter('decorationDemand'),
    rentScope: filter('rentScope'),
    layoutRooms: filter('layoutRooms'),
    areaBand: filter('areaBand'),
    priceBand: filter('priceBand'),
    contactType: filter('contactType'),
    sourceChannelCode: filter('sourceChannelCode'),
    createdFrom: filter('createdFrom'),
    createdTo: filter('createdTo'),
    followUpCycle: filter('followUpCycle'),
  };
}

@Controller('api/v1/crm')
export class CrmController {
  constructor(private readonly crmService: CrmService) {}

  @Get('reserve-housings')
  @Header('Cache-Control', 'no-store')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  async listReserveHousings(
    @CurrentTenant() tenant: TenantContext,
    @Query() query: ReserveHousingQuery,
    @Query('groupId', new ParseOptionalUuidPipe('groupId')) groupId?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('propertyCommunityId', new ParseOptionalUuidPipe('propertyCommunityId')) propertyCommunityId?: string,
    @Query('page') pageStr?: string,
    @Query('pageSize') pageSizeStr?: string,
  ) {
    const page = Math.max(1, Number(pageStr || 1));
    const pageSize = Math.min(100, Math.max(1, Number(pageSizeStr || 20)));
    const { items, total } = await this.crmService.listReserveHousings(
      tenant,
      parseReserveHousingFilters(query, groupId, storeId, tenant.memberId, propertyCommunityId),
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
    @Query() query: ReserveHousingQuery,
    @Query('groupId', new ParseOptionalUuidPipe('groupId')) groupId?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('propertyCommunityId', new ParseOptionalUuidPipe('propertyCommunityId')) propertyCommunityId?: string,
  ) {
    const buffer = await this.crmService.exportReserveHousingsXlsx(
      tenant,
      parseReserveHousingFilters(query, groupId, storeId, tenant.memberId, propertyCommunityId),
    );
    sendExcelReply(reply, `储备房源_${new Date().toISOString().slice(0, 10)}.xlsx`, buffer);
  }

  /** 业务员下拉：只要求房源查看权限，不依赖需组织管理权限的员工接口。 */
  @Get('reserve-housings/salesmen')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  listReserveHousingSalesmen(@CurrentTenant() tenant: TenantContext) {
    return this.crmService.listReserveHousingSalesmen(tenant);
  }

  /** 区域筛选候选：按当前工作范围返回全部区域，独立于列表分页。 */
  @Get('reserve-housings/area-options')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  listReserveHousingAreaOptions(@CurrentTenant() tenant: TenantContext) {
    return this.crmService.listReserveHousingAreaOptions(tenant);
  }

  /** 批量改派候选 / 页脚分项：与列表同筛选，但不受分页限制。 */
  @Get('reserve-housings/filter-summary')
  @Header('Cache-Control', 'no-store')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  summarizeReserveHousings(
    @CurrentTenant() tenant: TenantContext,
    @Query() query: ReserveHousingQuery,
    @Query('groupId', new ParseOptionalUuidPipe('groupId')) groupId?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('propertyCommunityId', new ParseOptionalUuidPipe('propertyCommunityId')) propertyCommunityId?: string,
  ) {
    return this.crmService.summarizeReserveHousings(
      tenant,
      parseReserveHousingFilters(query, groupId, storeId, tenant.memberId, propertyCommunityId),
    );
  }

  @Post('reserve-housings/filter-summary')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW, AUTH_CODES.RESERVE_HOUSING_BATCH_SALEMAN)
  verifyReserveHousingTransferCandidates(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(BatchTransferReserveHousingSalesmanSchema.pick({ ids: true, filters: true, oldSalesmanMemberId: true })))
    body: Pick<ReturnType<typeof BatchTransferReserveHousingSalesmanSchema.parse>, 'ids' | 'filters' | 'oldSalesmanMemberId'>,
  ) {
    return this.crmService.verifyReserveHousingTransferCandidates(tenant, body);
  }

  /** 操作日志：只读本模块实体的审计流水。 */
  @Get('reserve-housings/operation-logs')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  async listReserveHousingOperationLogs(
    @CurrentTenant() tenant: TenantContext,
    @Query() query: ReserveHousingOperationLogQuery,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('page') pageStr?: string,
    @Query('pageSize') pageSizeStr?: string,
  ) {
    const page = Math.max(1, Number(pageStr || 1));
    const pageSize = Math.min(100, Math.max(1, Number(pageSizeStr || 20)));
    const { items, total } = await this.crmService.listReserveHousingOperationLogs(
      tenant,
      parseReserveHousingOperationLogFilters(query, storeId),
      page,
      pageSize,
    );
    return paginated(items, page, pageSize, total);
  }

  @Get('reserve-housings/:id')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  getReserveHousing(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.crmService.getReserveHousingDetail(tenant, id);
  }


  @Post('reserve-housings/batch-salesman')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW, AUTH_CODES.RESERVE_HOUSING_BATCH_SALEMAN)
  batchTransferReserveHousingSalesman(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(BatchTransferCrmSalesmanSchema))
    body: ReturnType<typeof BatchTransferCrmSalesmanSchema.parse>,
  ) {
    if (body.targetType !== 'RESERVE_HOUSING') {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'targetType 必须为 RESERVE_HOUSING',
      );
    }
    return this.crmService.batchTransferReserveSalesman(tenant, 'HOUSING', body);
  }

  @Post('reserve-housings/batch-salesman/receipt')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW, AUTH_CODES.RESERVE_HOUSING_BATCH_SALEMAN)
  async verifyReserveHousingTransferReceipt(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(BatchTransferReserveHousingSalesmanSchema))
    body: ReturnType<typeof BatchTransferReserveHousingSalesmanSchema.parse>,
    @Query('includeResult') includeResult?: string,
  ) {
    const receipt = await this.crmService.batchTransferReserveSalesman(tenant, 'HOUSING', body, true);
    if (receipt && includeResult === 'true') {
      return { confirmed: true, updatedCount: receipt.updatedCount, updatedIds: receipt.updatedIds };
    }
    return { confirmed: receipt !== null };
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
    const { items, total, summary } = await this.crmService.listReserveCustomers(
      tenant,
      parseReserveCustomerFilters(query, groupId, storeId),
      page,
      pageSize,
      {
        ids: parseReserveCustomerListIds(query.ids),
        withSummary: requireScalarQueryString('withSummary', query.withSummary) === 'true',
      },
    );
    const payload = paginated(items, page, pageSize, total);
    return summary ? { ...payload, pagination: { ...payload.pagination, summary } } : payload;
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
    if (query.ids !== undefined) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '导出不接受 ids 参数，请使用筛选条件');
    }
    const { buffer, exportedCount, truncated } = await this.crmService.exportReserveCustomersXlsx(
      tenant,
      parseReserveCustomerFilters(query, groupId, storeId),
    );
    reply
      .header(RESERVE_CUSTOMER_EXPORT_COUNT_HEADER, String(exportedCount))
      .header(RESERVE_CUSTOMER_EXPORT_TRUNCATED_HEADER, String(truncated))
      .header('Access-Control-Expose-Headers', [
        'Content-Disposition',
        RESERVE_CUSTOMER_EXPORT_COUNT_HEADER,
        RESERVE_CUSTOMER_EXPORT_TRUNCATED_HEADER,
      ].join(', '));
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

  /** 只更新拿房审核开关：服务端 jsonb_set 按键合并，不整包覆盖其他保护规则。 */
  @Put('protect-rules/reserve-housing-audit')
  @RequirePermission(AUTH_CODES.SYSTEM_RULES_MANAGE)
  updateReserveHousingAuditRule(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(UpdateReserveHousingAuditRuleSchema))
    body: ReturnType<typeof UpdateReserveHousingAuditRuleSchema.parse>,
  ) {
    return this.crmService.updateReserveHousingAuditRule(tenant, body);
  }

  @Patch('protect-rules')
  @RequirePermission(AUTH_CODES.SYSTEM_RULES_MANAGE)
  patchProtectRules(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(PatchCrmProtectRuleSchema)) body: ReturnType<typeof PatchCrmProtectRuleSchema.parse>,
  ) {
    return this.crmService.upsertProtectRuleConfig(tenant, body);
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
    @Body(new ZodValidationPipe(BatchTransferCrmSalesmanSchema))
    body: ReturnType<typeof BatchTransferCrmSalesmanSchema.parse>,
  ) {
    if (body.targetType !== 'RESERVE_CUSTOMER') {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'targetType 必须为 RESERVE_CUSTOMER',
      );
    }
    return this.crmService.batchTransferReserveSalesman(tenant, 'CUSTOMER', body);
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

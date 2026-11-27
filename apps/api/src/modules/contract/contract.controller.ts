import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  AUTH_CODES,
  ContractSignRequestSchema,
  ContractTabStatusSchema,
  CreateBlacklistRequestSchema,
  CreateCaChannelRequestSchema,
  CreateContractTemplateRequestSchema,
  CreateEnterpriseContractRequestSchema,
  ExchangeContractRequestSchema,
  ExecuteCheckoutRequestSchema,
  ExtendContractRequestSchema,
  RenewContractRequestSchema,
  RentTypeSchema,
  SubleaseContractRequestSchema,
  UpdateEnterpriseContractStatusRequestSchema,
} from '@mengine/contracts';
import { sendExcelReply } from '../../common/excel.util';
import { paginated } from '../../common/http-envelope';
import { CurrentTenant, RequirePermission, type TenantContext } from '../../common/tenant.context';
import { ParseOptionalUuidPipe, ZodValidationPipe } from '../../common/zod-validation.pipe';
import { ContractService } from './contract.service';

const FlexibleContractBodySchema = z.object({}).passthrough();

@Controller('api/v1')
export class ContractController {
  constructor(private readonly contractService: ContractService) {}

  @Get('contracts')
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_VIEW)
  async listContracts(
    @CurrentTenant() tenant: TenantContext,
    @Query('rentType', new ZodValidationPipe(RentTypeSchema)) rentType: ReturnType<typeof RentTypeSchema.parse>,
    @Query('businessType') businessType?: string,
    @Query('contractStatus') contractStatus?: string,
    @Query('tabStatus', new ZodValidationPipe(ContractTabStatusSchema.optional()))
    tabStatus?: z.infer<typeof ContractTabStatusSchema>,
    @Query('contractType') contractType?: string,
    @Query('contractNature') contractNature?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('keyword') keyword?: string,
    @Query('page') pageStr?: string,
    @Query('pageSize') pageSizeStr?: string,
  ) {
    const page = Math.max(1, Number(pageStr || 1));
    const pageSize = Math.min(100, Math.max(1, Number(pageSizeStr || 20)));
    const { items, total } = await this.contractService.listContracts(
      tenant,
      { rentType, businessType, contractStatus, tabStatus, contractType, contractNature, storeId, startDate, endDate, keyword },
      page,
      pageSize,
    );
    return paginated(items, page, pageSize, total);
  }

  @Get('contracts/export')
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_VIEW)
  async exportContractsExcel(
    @CurrentTenant() tenant: TenantContext,
    @Res() reply: FastifyReply,
    @Query('rentType', new ZodValidationPipe(RentTypeSchema)) rentType: ReturnType<typeof RentTypeSchema.parse>,
    @Query('businessType') businessType?: string,
    @Query('contractStatus') contractStatus?: string,
    @Query('tabStatus', new ZodValidationPipe(ContractTabStatusSchema.optional()))
    tabStatus?: z.infer<typeof ContractTabStatusSchema>,
    @Query('contractType') contractType?: string,
    @Query('contractNature') contractNature?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('keyword') keyword?: string,
  ) {
    const file = await this.contractService.exportContractsExcel(tenant, {
      rentType,
      businessType,
      contractStatus,
      tabStatus,
      contractType,
      contractNature,
      storeId,
      startDate,
      endDate,
      keyword,
    });
    sendExcelReply(reply, file.filename, file.buffer);
  }

  @Post('contracts/preview-bills')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_CREATE)
  previewContractBills(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(FlexibleContractBodySchema)) body: Record<string, unknown>,
  ) {
    return this.contractService.previewContractBills(tenant, body);
  }

  @Post('contracts/register-tenant/check')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_CREATE)
  registerTenantCheck(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(FlexibleContractBodySchema)) body: Record<string, unknown>,
  ) {
    return this.contractService.registerTenantCheck(tenant, body);
  }

  @Post('contracts/register-tenant')
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_CREATE)
  registerTenant(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(FlexibleContractBodySchema)) body: Record<string, unknown>,
  ) {
    return this.contractService.createContract(tenant, body);
  }

  @Post('contracts')
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_CREATE)
  createContract(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(FlexibleContractBodySchema)) body: Record<string, unknown>,
  ) {
    return this.contractService.createContract(tenant, body);
  }

  @Get('contracts/summary-counts')
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_VIEW)
  getSummaryCounts(
    @CurrentTenant() tenant: TenantContext,
    @Query('rentType', new ZodValidationPipe(RentTypeSchema)) rentType: ReturnType<typeof RentTypeSchema.parse>,
  ) {
    return this.contractService.getSummaryCounts(tenant, rentType);
  }

  @Get('contracts/blacklist')
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_VIEW)
  listBlacklist(@CurrentTenant() tenant: TenantContext) {
    return this.contractService.listBlacklist(tenant.companyId);
  }

  @Post('contracts/blacklist')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  createBlacklist(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateBlacklistRequestSchema))
    body: ReturnType<typeof CreateBlacklistRequestSchema.parse>,
  ) {
    return this.contractService.createBlacklist(tenant, body);
  }

  @Delete('contracts/blacklist/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  async deleteBlacklist(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.contractService.deleteBlacklist(tenant.companyId, id);
  }

  @Get('contracts/:contractId')
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_VIEW)
  getContractDetail(@CurrentTenant() tenant: TenantContext, @Param('contractId', ParseUUIDPipe) contractId: string) {
    return this.contractService.getContractDetail(tenant, contractId);
  }

  @Patch('contracts/:contractId')
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_CREATE)
  updateContract(
    @CurrentTenant() tenant: TenantContext,
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @Body(new ZodValidationPipe(FlexibleContractBodySchema)) body: Record<string, unknown>,
  ) {
    return this.contractService.updateTenantContract(tenant, contractId, body);
  }

  @Put('contracts/:contractId/tenant')
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_CREATE)
  updateTenantContract(
    @CurrentTenant() tenant: TenantContext,
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @Body(new ZodValidationPipe(FlexibleContractBodySchema)) body: Record<string, unknown>,
  ) {
    return this.contractService.updateTenantContract(tenant, contractId, body);
  }

  @Post('contracts/:contractId/sign')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_SIGN)
  signContract(
    @CurrentTenant() tenant: TenantContext,
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @Body(new ZodValidationPipe(ContractSignRequestSchema)) body: ReturnType<typeof ContractSignRequestSchema.parse>,
  ) {
    return this.contractService.signContract(tenant, contractId, body);
  }

  @Post('contracts/:contractId/renew')
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_CREATE)
  renewContract(
    @CurrentTenant() tenant: TenantContext,
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @Body(new ZodValidationPipe(RenewContractRequestSchema))
    body: ReturnType<typeof RenewContractRequestSchema.parse>,
  ) {
    return this.contractService.renewContract(tenant, contractId, body);
  }

  @Get('contracts/:contractId/checkout-preview')
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_CHECKOUT)
  previewCheckout(
    @CurrentTenant() tenant: TenantContext,
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @Query('actualCheckoutDate') actualCheckoutDate?: string,
  ) {
    const date = actualCheckoutDate || new Date().toISOString().slice(0, 10);
    return this.contractService.previewCheckout(tenant, contractId, date);
  }

  @Post('contracts/:contractId/checkout')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_CHECKOUT)
  executeCheckout(
    @CurrentTenant() tenant: TenantContext,
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @Body(new ZodValidationPipe(ExecuteCheckoutRequestSchema))
    body: ReturnType<typeof ExecuteCheckoutRequestSchema.parse>,
  ) {
    return this.contractService.executeCheckout(tenant, contractId, body);
  }

  @Post('contracts/:contractId/exchange')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_CHECKOUT)
  exchangeContract(
    @CurrentTenant() tenant: TenantContext,
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @Body(new ZodValidationPipe(ExchangeContractRequestSchema))
    body: ReturnType<typeof ExchangeContractRequestSchema.parse>,
  ) {
    return this.contractService.exchangeContract(tenant, contractId, body);
  }

  @Post('contracts/:contractId/sublease')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_CHECKOUT)
  subleaseContract(
    @CurrentTenant() tenant: TenantContext,
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @Body(new ZodValidationPipe(SubleaseContractRequestSchema))
    body: ReturnType<typeof SubleaseContractRequestSchema.parse>,
  ) {
    return this.contractService.subleaseContract(tenant, contractId, body);
  }

  @Post('contracts/:contractId/extend')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_CREATE)
  extendContract(
    @CurrentTenant() tenant: TenantContext,
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @Body(new ZodValidationPipe(ExtendContractRequestSchema))
    body: ReturnType<typeof ExtendContractRequestSchema.parse>,
  ) {
    return this.contractService.extendContract(tenant, contractId, body);
  }

  @Post('contracts/:contractId/terminate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_CHECKOUT)
  terminateContract(@CurrentTenant() tenant: TenantContext, @Param('contractId', ParseUUIDPipe) contractId: string) {
    return this.contractService.terminateContract(tenant, contractId);
  }

  @Post('contracts/:contractId/toggle-freeze')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_CHECKOUT)
  toggleFreezeContract(@CurrentTenant() tenant: TenantContext, @Param('contractId', ParseUUIDPipe) contractId: string) {
    return this.contractService.toggleFreezeContract(tenant, contractId);
  }

  @Get('legal-subjects')
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_VIEW)
  listLegalSubjects(@CurrentTenant() tenant: TenantContext) {
    return this.contractService.listLegalSubjects(tenant.companyId);
  }

  @Get('contract-channels')
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_VIEW)
  listCaChannels(@CurrentTenant() tenant: TenantContext) {
    return this.contractService.listCaChannels(tenant.companyId);
  }

  @Post('contract-channels')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  createCaChannel(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateCaChannelRequestSchema))
    body: ReturnType<typeof CreateCaChannelRequestSchema.parse>,
  ) {
    return this.contractService.createCaChannel(tenant.companyId, body);
  }

  @Get('contract-templates')
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_VIEW)
  listTemplates(
    @CurrentTenant() tenant: TenantContext,
    @Query('businessType') businessType?: string,
    @Query('rentType') rentType?: string,
  ) {
    return this.contractService.listTemplates(tenant.companyId, { businessType, rentType });
  }

  @Post('contract-templates')
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_CREATE)
  createTemplate(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateContractTemplateRequestSchema))
    body: ReturnType<typeof CreateContractTemplateRequestSchema.parse>,
  ) {
    return this.contractService.createTemplate(tenant.companyId, body);
  }

  @Get('enterprise-contracts')
  @RequirePermission(AUTH_CODES.CONTRACT_ENTERPRISE_MANAGE)
  async listEnterpriseContracts(
    @CurrentTenant() tenant: TenantContext,
    @Query('customerState') customerState?: string,
    @Query('page') pageStr?: string,
    @Query('pageSize') pageSizeStr?: string,
  ) {
    const page = Math.max(1, Number(pageStr || 1));
    const pageSize = Math.min(100, Math.max(1, Number(pageSizeStr || 20)));
    const { items, total } = await this.contractService.listEnterpriseContracts(
      tenant.companyId,
      customerState,
      page,
      pageSize,
    );
    return paginated(items, page, pageSize, total);
  }

  @Post('enterprise-contracts')
  @RequirePermission(AUTH_CODES.CONTRACT_ENTERPRISE_MANAGE)
  createEnterpriseContract(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateEnterpriseContractRequestSchema))
    body: ReturnType<typeof CreateEnterpriseContractRequestSchema.parse>,
  ) {
    return this.contractService.createEnterpriseContract(tenant, body);
  }

  @Patch('enterprise-contracts/:id/status')
  @RequirePermission(AUTH_CODES.CONTRACT_ENTERPRISE_MANAGE)
  updateEnterpriseContractStatus(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UpdateEnterpriseContractStatusRequestSchema))
    body: ReturnType<typeof UpdateEnterpriseContractStatusRequestSchema.parse>,
  ) {
    return this.contractService.updateEnterpriseContractStatus(tenant.companyId, id, body.customerState);
  }
}

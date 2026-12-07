import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  AUTH_CODES,
  BusinessTypeSchema,
  ContractSignRequestSchema,
  ContractTabStatusSchema,
  ContractTypeSchema,
  CreateBlacklistRequestSchema,
  CreateCaChannelRequestSchema,
  CreateContractTemplateRequestSchema,
  type HousingFilingPatch,
  type HousingFilingQuery,
  CreateEnterpriseContractRequestSchema,
  ExchangeContractRequestSchema,
  HousingFilingPatchSchema,
  HousingFilingSettingSchema,
  type HousingFilingSetting,
  HousingFilingQuerySchema,
  CheckoutPreviewQuerySchema,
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
import { ParseOptionalUuidPipe, UUID_REGEX, ZodValidationPipe } from '../../common/zod-validation.pipe';
import { ContractService } from './contract.service';

const FlexibleContractBodySchema = z.object({}).passthrough();
const CheckoutPreviewWithAdjustmentsSchema = ExecuteCheckoutRequestSchema.pick({
  actualCheckoutDate: true,
  adjustments: true,
});

const ContractKindSchema = z.enum(['STANDARD', 'NON_STANDARD']);
const TemplateMediumSchema = z.enum(['ELECTRONIC', 'PAPER', 'DEPOSIT']);

const CreateQftContractTemplateRequestSchema = CreateContractTemplateRequestSchema.extend({
  contractKind: ContractKindSchema.optional(),
  applicableStoreIds: z.array(z.string().uuid()).max(50).optional(),
  houseTypeCode: z.string().max(64).nullable().optional(),
  trustType: z.number().int().nullable().optional(),
  templateContentHtml: z.string().max(200_000).nullable().optional(),
});

const UpdateContractTemplateRequestSchema = z
  .object({
    templateName: z.string().min(1).max(160).optional(),
    businessType: BusinessTypeSchema.optional(),
    rentType: RentTypeSchema.optional(),
    contractType: ContractTypeSchema.optional(),
    contractKind: ContractKindSchema.optional(),
    legalSubjectId: z.string().uuid().nullable().optional(),
    applicableStoreIds: z.array(z.string().uuid()).max(50).optional(),
    houseTypeCode: z.string().max(64).nullable().optional(),
    trustType: z.number().int().nullable().optional(),
    subjectCount: z.number().int().min(1).max(9).optional(),
    templateContentHtml: z.string().max(200_000).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

const SetTemplateStampRequestSchema = z
  .object({
    stampPersonOnly: z.boolean(),
    personMemberIds: z.array(z.string().uuid()).max(50),
  })
  .strict();

const MergeContractGatesRequestSchema = z
  .object({
    tenantsBefore: z.boolean().optional(),
    housingBefore: z.boolean().optional(),
    tenantsAfter: z.boolean().optional(),
    housingAfter: z.boolean().optional(),
    tenantCheckout: z.boolean().optional(),
    landlordCheckout: z.boolean().optional(),
  })
  .strict();

const emptyQueryToUndefined = (value: unknown) => (value === '' || value === undefined ? undefined : value);

const ContractStoreIdsQuerySchema = z.preprocess(
  (value) => typeof value === 'string' ? [value] : value,
  z.array(z.string().trim().toLowerCase().regex(UUID_REGEX)).nonempty().optional(),
);

const TemplateListQuerySchema = z.object({
  businessType: z.preprocess(emptyQueryToUndefined, BusinessTypeSchema.optional()),
  rentType: z.preprocess(emptyQueryToUndefined, RentTypeSchema.optional()),
  contractKind: z.preprocess(emptyQueryToUndefined, ContractKindSchema.optional()),
  contractType: z.preprocess(emptyQueryToUndefined, ContractTypeSchema.optional()),
  templateMedium: z.preprocess(emptyQueryToUndefined, TemplateMediumSchema.optional()),
  includeInactive: z.preprocess(emptyQueryToUndefined, z.enum(['true', 'false']).optional()),
});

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
    @Query('storeIds', new ZodValidationPipe(ContractStoreIdsQuerySchema)) storeIds?: string[],
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('dateType') dateType?: string,
    @Query('keyword') keyword?: string,
    @Query('isUploaded') isUploaded?: string,
    @Query('isSigned') isSigned?: string,
    @Query('expireSort') expireSort?: string,
    @Query('contractKind') contractKind?: string,
    @Query('contractCategory') contractCategory?: string,
    @Query('page') pageStr?: string,
    @Query('pageSize') pageSizeStr?: string,
  ) {
    const page = Math.max(1, Number(pageStr || 1));
    const pageSize = Math.min(100, Math.max(1, Number(pageSizeStr || 20)));
    const { items, total } = await this.contractService.listContracts(
      tenant,
      {
        rentType,
        businessType,
        contractStatus,
        tabStatus,
        contractType,
        contractNature,
        storeId,
        storeIds,
        startDate,
        endDate,
        dateType,
        keyword,
        isUploaded,
        isSigned,
        expireSort,
        contractKind,
        contractCategory,
      },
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
    @Query('storeIds', new ZodValidationPipe(ContractStoreIdsQuerySchema)) storeIds?: string[],
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('dateType') dateType?: string,
    @Query('keyword') keyword?: string,
    @Query('isUploaded') isUploaded?: string,
    @Query('isSigned') isSigned?: string,
    @Query('expireSort') expireSort?: string,
    @Query('contractKind') contractKind?: string,
    @Query('contractCategory') contractCategory?: string,
  ) {
    const file = await this.contractService.exportContractsExcel(tenant, {
      rentType,
      businessType,
      contractStatus,
      tabStatus,
      contractType,
      contractNature,
      storeId,
      storeIds,
      startDate,
      endDate,
      dateType,
      keyword,
      isUploaded,
      isSigned,
      expireSort,
      contractKind,
      contractCategory,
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

  @Get('tenant/settings/housing-filing')
  getHousingFilingSetting(@CurrentTenant() tenant: TenantContext) {
    return this.contractService.getHousingFilingSetting(tenant);
  }

  @Put('tenant/settings/housing-filing')
  setHousingFilingSetting(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(HousingFilingSettingSchema)) body: HousingFilingSetting,
  ) {
    return this.contractService.setHousingFilingSetting(tenant, body);
  }

  /**
   * 住建备案窄读接口：持查看码，读范围复用合同详情；开关关闭只回门禁结果。
   */
  @Get('contracts/:contractId/housing-filing')
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_VIEW)
  getHousingFiling(
    @CurrentTenant() tenant: TenantContext,
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @Query(new ZodValidationPipe(HousingFilingQuerySchema)) query: HousingFilingQuery,
  ) {
    return this.contractService.getContractHousingFiling(tenant, contractId, query);
  }

  /**
   * 住建备案窄写接口：查看码与编辑码都需要；状态、版本、范围与开关均在事务内复验。
   */
  @Patch('contracts/:contractId/housing-filing')
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_VIEW, AUTH_CODES.CONTRACT_TREATY_CREATE)
  patchHousingFiling(
    @CurrentTenant() tenant: TenantContext,
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @Body(new ZodValidationPipe(HousingFilingPatchSchema)) body: HousingFilingPatch,
  ) {
    return this.contractService.patchContractHousingFiling(tenant, contractId, body);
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

  @Get('contracts/:contractId/renewal-hint')
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_CREATE)
  getRenewalHint(@CurrentTenant() tenant: TenantContext, @Param('contractId', ParseUUIDPipe) contractId: string) {
    return this.contractService.getRenewalHint(tenant, contractId);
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
    @Query(new ZodValidationPipe(CheckoutPreviewQuerySchema))
    query: ReturnType<typeof CheckoutPreviewQuerySchema.parse>,
  ) {
    const date = query.actualCheckoutDate || new Date().toISOString().slice(0, 10);
    const prepaidElectricity =
      query.prepaidElectricityQuantity && query.prepaidElectricityUnitPrice
        ? { quantity: query.prepaidElectricityQuantity, unitPrice: query.prepaidElectricityUnitPrice }
        : null;
    return this.contractService.previewCheckout(tenant, contractId, date, {
      checkoutNature: query.checkoutNature,
      penaltyAmount: query.penaltyAmount,
      prepaidElectricity,
      energyDeductTotal: query.energyDeductTotal,
    });
  }

  @Post('contracts/:contractId/checkout-preview')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_CHECKOUT)
  previewCheckoutWithAdjustments(
    @CurrentTenant() tenant: TenantContext,
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @Body(new ZodValidationPipe(CheckoutPreviewWithAdjustmentsSchema))
    body: z.infer<typeof CheckoutPreviewWithAdjustmentsSchema>,
  ) {
    return this.contractService.previewCheckout(tenant, contractId, body.actualCheckoutDate, {
      adjustments: body.adjustments,
    });
  }

  @Post('contracts/:contractId/checkout')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_CHECKOUT)
  executeCheckout(
    @CurrentTenant() tenant: TenantContext,
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @Body(new ZodValidationPipe(ExecuteCheckoutRequestSchema))
    body: ReturnType<typeof ExecuteCheckoutRequestSchema.parse>,
    @Query('previewBillLineKeys', new ZodValidationPipe(z.string().max(128).optional())) previewBillLineKeys?: string,
  ) {
    return this.contractService.executeCheckout(tenant, contractId, { ...body, previewBillLineKeys });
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
    @Query('contractKind') contractKind?: string,
    @Query('contractType') contractType?: string,
    @Query('templateMedium') templateMedium?: string,
    @Query('includeInactive') includeInactive?: string,
  ) {
    const query = TemplateListQuerySchema.parse({
      businessType,
      rentType,
      contractKind,
      contractType,
      templateMedium,
      includeInactive,
    });
    return this.contractService.listTemplates(tenant, {
      businessType: query.businessType,
      rentType: query.rentType,
      contractKind: query.contractKind,
      contractType: query.contractType,
      templateMedium: query.templateMedium,
      includeInactive: query.includeInactive === 'true',
    });
  }

  @Post('contract-templates')
  @RequirePermission(AUTH_CODES.SYSTEM_RULES_MANAGE)
  createTemplate(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateQftContractTemplateRequestSchema))
    body: ReturnType<typeof CreateQftContractTemplateRequestSchema.parse>,
  ) {
    return this.contractService.createTemplate(tenant, body);
  }

  @Get('contract-templates/:id')
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_VIEW)
  getTemplate(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.contractService.getTemplate(tenant, id);
  }

  @Patch('contract-templates/:id')
  @RequirePermission(AUTH_CODES.SYSTEM_RULES_MANAGE)
  updateTemplate(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UpdateContractTemplateRequestSchema))
    body: ReturnType<typeof UpdateContractTemplateRequestSchema.parse>,
  ) {
    return this.contractService.updateTemplate(tenant, id, body);
  }

  @Put('contract-templates/:id/stamp')
  @RequirePermission(AUTH_CODES.SYSTEM_RULES_MANAGE)
  setTemplateStamp(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(SetTemplateStampRequestSchema))
    body: ReturnType<typeof SetTemplateStampRequestSchema.parse>,
  ) {
    return this.contractService.setTemplateStamp(tenant, id, body);
  }

  @Post('contract-templates/:id/stamp-mark')
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_SIGN)
  markTemplateStamped(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.contractService.markTemplateStamped(tenant, id);
  }

  @Get('contract-gates')
  @RequirePermission(AUTH_CODES.SYSTEM_RULES_MANAGE)
  getContractGates(@CurrentTenant() tenant: TenantContext) {
    return this.contractService.getContractGates(tenant);
  }

  @Patch('contract-gates')
  @RequirePermission(AUTH_CODES.SYSTEM_RULES_MANAGE)
  mergeContractGates(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(MergeContractGatesRequestSchema))
    body: ReturnType<typeof MergeContractGatesRequestSchema.parse>,
  ) {
    return this.contractService.mergeContractGates(tenant, body);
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

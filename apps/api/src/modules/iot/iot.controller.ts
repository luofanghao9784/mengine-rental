import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AUTH_CODES,
  BatchBindSmartDevicesRequestSchema,
  CreateIotVendorAccountRequestSchema,
  CreateMeterRecordRequestSchema,
  CreateSmartDeviceRequestSchema,
  DispatchIotCommandRequestSchema,
  ERROR_CODES,
  IssueLockPasswordRequestSchema,
  RunIotEnforcementRequestSchema,
  UpdateSmartDeviceRequestSchema,
  UpsertUtilityRuleRequestSchema,
} from '@mengine/contracts';
import { DomainHttpException, paginated } from '../../common/http-envelope';
import { assertIotWebhookRequest } from '../../common/iot-webhook-signature';
import { CurrentTenant, Public, RequirePermission, type TenantContext } from '../../common/tenant.context';
import { ParseOptionalUuidPipe, ZodValidationPipe } from '../../common/zod-validation.pipe';
import { IotService } from './iot.service';

function parseAllowedQuery<T extends string>(raw: string | undefined, allowed: readonly T[], fieldName: string): T | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const value = raw.trim() as T;
  if (!allowed.includes(value)) {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, `${fieldName} 不在允许范围内`);
  }
  return value;
}

function parseBinaryStateQuery(raw: string | undefined, fieldName: string): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  if (raw === '0' || raw === '1') return Number(raw);
  throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, `${fieldName} 只能是 0 或 1`);
}

function parseTrueQuery(raw: string | undefined, fieldName: string): boolean | undefined {
  if (raw === undefined || raw.trim() === '' || raw === 'false') return undefined;
  if (raw === 'true') return true;
  throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, `${fieldName} 只能是 true`);
}

function parsePositiveIntQuery(raw: string | undefined, defaultValue: number, fieldName: string): number {
  if (raw === undefined || raw.trim() === '') return defaultValue;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, `${fieldName} 必须为正整数`);
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, `${fieldName} 必须为正整数`);
  }
  return parsed;
}

const AbnormalNotifyRolesSchema = z.array(z.enum(['BUTLER', 'IN_SALESMAN', 'OUT_SALESMAN']));

const ExtendedCreateSmartDeviceRequestSchema = CreateSmartDeviceRequestSchema.extend({
  abnormalNotifyRoles: AbnormalNotifyRolesSchema.optional(),
});

const ExtendedUpsertUtilityRuleRequestSchema = UpsertUtilityRuleRequestSchema.extend({
  abnormalNotifyRoles: AbnormalNotifyRolesSchema.optional(),
});

@Controller('api/v1/iot')
export class IotController {
  constructor(private readonly iotService: IotService) {}

  @Get('brands')
  @RequirePermission(AUTH_CODES.IOT_DEVICE_MANAGE)
  listBrands() {
    return this.iotService.listBrands();
  }

  @Get('vendor-accounts')
  @RequirePermission(AUTH_CODES.IOT_DEVICE_MANAGE)
  listVendorAccounts(@CurrentTenant() tenant: TenantContext) {
    return this.iotService.listVendorAccounts(tenant.companyId);
  }

  @Post('vendor-accounts')
  @RequirePermission(AUTH_CODES.IOT_DEVICE_MANAGE)
  createVendorAccount(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateIotVendorAccountRequestSchema))
    body: ReturnType<typeof CreateIotVendorAccountRequestSchema.parse>,
  ) {
    return this.iotService.createVendorAccount(tenant.companyId, body);
  }

  @Get('devices/summary')
  @RequirePermission(AUTH_CODES.IOT_DEVICE_MANAGE)
  getDeviceSummary(@CurrentTenant() tenant: TenantContext, @Query('deviceType') deviceType?: string) {
    return this.iotService.getDeviceSummary(tenant, deviceType);
  }

  @Get('devices/abnormal-stats')
  @RequirePermission(AUTH_CODES.IOT_DEVICE_MANAGE)
  getAbnormalStats(@CurrentTenant() tenant: TenantContext) {
    return this.iotService.getAbnormalStats(tenant);
  }

  @Get('unified/:deviceType')
  @RequirePermission(AUTH_CODES.SMART_DEVICE_UNIFIED_VIEW)
  listUnifiedDevices(
    @CurrentTenant() tenant: TenantContext,
    @Param('deviceType') deviceType: string,
    @Query('abnormalOnly') abnormalOnlyStr?: string,
    @Query('brandNo') brandNo?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('keyword') keyword?: string,
    @Query('relayState') relayStateStr?: string,
    @Query('onlineState') onlineStateStr?: string,
    @Query('butlerMemberId', new ParseOptionalUuidPipe('butlerMemberId')) butlerMemberId?: string,
    @Query('butlerKeyword') butlerKeyword?: string,
    @Query('businessType') businessType?: string,
    @Query('building') building?: string,
    @Query('unitName') unitName?: string,
    @Query('propertyKeyword') propertyKeyword?: string,
    @Query('roomId', new ParseOptionalUuidPipe('roomId')) roomId?: string,
    @Query('lowBattery') lowBatteryStr?: string,
    @Query('lowSurplus') lowSurplusStr?: string,
    @Query('linkState') linkState?: string,
    @Query('sort') sort?: string,
    @Query('sortOrder') sortOrder?: string,
    @Query('export') exportStr?: string,
    @Query('page') pageStr?: string,
    @Query('pageSize') pageSizeStr?: string,
  ) {
    const exporting = exportStr === '1' || exportStr === 'true';
    const page = exporting ? 1 : parsePositiveIntQuery(pageStr, 1, 'page');
    const pageSize = exporting ? 1000 : Math.min(100, parsePositiveIntQuery(pageSizeStr, 30, 'pageSize'));
    const relayState = relayStateStr === '0' || relayStateStr === '1' ? Number(relayStateStr) : undefined;
    const onlineState = parseBinaryStateQuery(onlineStateStr, 'onlineState');
    return this.iotService.listUnifiedDevices(
      tenant,
      deviceType,
      {
        abnormalOnly: abnormalOnlyStr === 'true',
        brandNo,
        storeId,
        keyword,
        relayState,
        onlineState,
        butlerMemberId,
        butlerKeyword,
        businessType: parseAllowedQuery(businessType, ['WHOLE', 'JOINT', 'CENTRALIZED'], 'businessType'),
        building,
        unitName,
        propertyKeyword,
        roomId,
        lowBattery: parseTrueQuery(lowBatteryStr, 'lowBattery'),
        lowSurplus: parseTrueQuery(lowSurplusStr, 'lowSurplus'),
        linkState: parseAllowedQuery(linkState, ['LINKED', 'UNLINKED'], 'linkState'),
        sort: parseAllowedQuery(sort, ['battery'], 'sort'),
        sortOrder: parseAllowedQuery(sortOrder, ['asc', 'desc'], 'sortOrder'),
      },
      page,
      pageSize,
    );
  }

  @Get('devices')
  @RequirePermission(AUTH_CODES.IOT_DEVICE_MANAGE)
  async listDevices(
    @CurrentTenant() tenant: TenantContext,
    @Query('deviceType') deviceType?: string,
    @Query('abnormalOnly') abnormalOnlyStr?: string,
    @Query('brandNo') brandNo?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('keyword') keyword?: string,
    @Query('relayState') relayStateStr?: string,
    @Query('page') pageStr?: string,
    @Query('pageSize') pageSizeStr?: string,
  ) {
    const page = parsePositiveIntQuery(pageStr, 1, 'page');
    const pageSize = Math.min(100, parsePositiveIntQuery(pageSizeStr, 30, 'pageSize'));
    const relayState = relayStateStr === '0' || relayStateStr === '1' ? Number(relayStateStr) : undefined;
    const { items, total } = await this.iotService.listDevices(
      tenant,
      { deviceType, abnormalOnly: abnormalOnlyStr === 'true', brandNo, storeId, keyword, relayState },
      page,
      pageSize,
    );
    return paginated(items, page, pageSize, total);
  }

  @Post('devices/batch-bind')
  @RequirePermission(AUTH_CODES.IOT_DEVICE_MANAGE)
  batchBindDevices(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(BatchBindSmartDevicesRequestSchema))
    body: ReturnType<typeof BatchBindSmartDevicesRequestSchema.parse>,
  ) {
    return this.iotService.batchBindDevices(tenant, body);
  }

  @Post('devices')
  @RequirePermission(AUTH_CODES.IOT_DEVICE_MANAGE)
  createDevice(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(ExtendedCreateSmartDeviceRequestSchema))
    body: z.infer<typeof ExtendedCreateSmartDeviceRequestSchema>,
  ) {
    return this.iotService.createDevice(tenant, body);
  }

  @Get('devices/:deviceId/notify-targets')
  @RequirePermission(AUTH_CODES.IOT_DEVICE_MANAGE)
  getDeviceNotifyTargets(
    @CurrentTenant() tenant: TenantContext,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
  ) {
    return this.iotService.getDeviceNotifyTargets(tenant, deviceId);
  }

  @Patch('devices/:deviceId')
  @RequirePermission(AUTH_CODES.IOT_DEVICE_MANAGE)
  updateDevice(
    @CurrentTenant() tenant: TenantContext,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
    @Body(new ZodValidationPipe(UpdateSmartDeviceRequestSchema))
    body: ReturnType<typeof UpdateSmartDeviceRequestSchema.parse>,
  ) {
    return this.iotService.updateDevice(tenant, deviceId, body);
  }

  @Get('devices/:deviceId/records')
  @RequirePermission(AUTH_CODES.IOT_DEVICE_MANAGE)
  listMeterRecords(@CurrentTenant() tenant: TenantContext, @Param('deviceId', ParseUUIDPipe) deviceId: string) {
    return this.iotService.listMeterRecords(tenant, deviceId);
  }

  @Post('devices/:deviceId/records')
  @RequirePermission(AUTH_CODES.IOT_DEVICE_MANAGE)
  createMeterRecord(
    @CurrentTenant() tenant: TenantContext,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
    @Body(new ZodValidationPipe(CreateMeterRecordRequestSchema))
    body: ReturnType<typeof CreateMeterRecordRequestSchema.parse>,
  ) {
    return this.iotService.createMeterRecord(tenant, deviceId, body);
  }

  @Post('devices/:deviceId/commands')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.IOT_DEVICE_MANAGE)
  dispatchCommand(
    @CurrentTenant() tenant: TenantContext,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
    @Body(new ZodValidationPipe(DispatchIotCommandRequestSchema))
    body: ReturnType<typeof DispatchIotCommandRequestSchema.parse>,
  ) {
    return this.iotService.dispatchCommand(tenant, deviceId, body);
  }

  @Get('devices/:deviceId/passwords')
  @RequirePermission(AUTH_CODES.IOT_DEVICE_MANAGE)
  listLockPasswords(@CurrentTenant() tenant: TenantContext, @Param('deviceId', ParseUUIDPipe) deviceId: string) {
    return this.iotService.listLockPasswords(tenant, deviceId);
  }

  @Post('devices/:deviceId/passwords')
  @RequirePermission(AUTH_CODES.IOT_DEVICE_MANAGE)
  issueLockPassword(
    @CurrentTenant() tenant: TenantContext,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
    @Body(new ZodValidationPipe(IssueLockPasswordRequestSchema))
    body: ReturnType<typeof IssueLockPasswordRequestSchema.parse>,
  ) {
    return this.iotService.issueLockPassword(tenant, deviceId, body);
  }

  @Post('passwords/:passwordId/toggle-freeze')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.IOT_DEVICE_MANAGE)
  togglePasswordFreeze(@CurrentTenant() tenant: TenantContext, @Param('passwordId', ParseUUIDPipe) passwordId: string) {
    return this.iotService.toggleLockPasswordFreeze(tenant, passwordId);
  }

  @Get('utility-rules')
  @RequirePermission(AUTH_CODES.IOT_DEVICE_MANAGE)
  listUtilityRules(@CurrentTenant() tenant: TenantContext) {
    return this.iotService.listUtilityRules(tenant);
  }

  @Put('utility-rules')
  @RequirePermission(AUTH_CODES.IOT_DEVICE_MANAGE)
  upsertUtilityRule(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(ExtendedUpsertUtilityRuleRequestSchema))
    body: z.infer<typeof ExtendedUpsertUtilityRuleRequestSchema>,
  ) {
    return this.iotService.upsertUtilityRule(tenant, body);
  }

  @Post('utility-rules/enforce')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.IOT_DEVICE_MANAGE)
  enforceUtilityRules(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(RunIotEnforcementRequestSchema))
    body: ReturnType<typeof RunIotEnforcementRequestSchema.parse>,
  ) {
    return this.iotService.enforceUtilityRules(tenant, body);
  }

  @Delete('devices/:deviceId')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.IOT_DEVICE_MANAGE)
  unbindDevice(@CurrentTenant() tenant: TenantContext, @Param('deviceId', ParseUUIDPipe) deviceId: string) {
    return this.iotService.unbindDevice(tenant, deviceId);
  }

  @Public()
  @Post('webhooks/:brandNo')
  @HttpCode(HttpStatus.OK)
  receiveWebhook(@Req() req: FastifyRequest, @Param('brandNo') brandNo: string) {
    assertIotWebhookRequest(req);
    return this.iotService.receiveWebhook(brandNo);
  }
}

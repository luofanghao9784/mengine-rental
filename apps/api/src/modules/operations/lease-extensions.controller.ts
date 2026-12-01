import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  AUTH_CODES,
  writablePii,
  BatchVerifyPropertiesSchema,
  CompletePatrolTaskSchema,
  CreateHotelOrderSchema,
  CreatePatrolPlanSchema,
  CreatePatrolTaskSchema,
  FilePropertyVerifySchema,
  GeneratePatrolTasksSchema,
  TransitionHotelOrderSchema,
  UpsertPatrolRuleSchema,
} from '@mengine/contracts';
import { sendExcelReply } from '../../common/excel.util';
import { CurrentTenant, RequirePermission, type TenantContext } from '../../common/tenant.context';
import { ParseOptionalUuidPipe, ZodValidationPipe } from '../../common/zod-validation.pipe';
import { QftLeaseExtensionsService } from './qft-lease-extensions.service';

const ChangePatrolUserSchema = z.object({
  butlerMemberId: z.string().uuid(),
  inspectorName: writablePii(z.string().min(1).max(80)).optional(),
  remark: z.string().max(500).nullable().optional(),
});

const CancelPatrolTaskSchema = z.object({
  cancelType: z.enum(['MANUAL', 'AUTO']).default('MANUAL'),
  remark: z.string().max(500).nullable().optional(),
});

const HotelOrderCalculatorSchema = z.object({
  checkInDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD'),
  checkOutDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD'),
  nightlyRate: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
  roomId: z.string().uuid().nullable().optional(),
  depositAmount: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
  discountAmount: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
});

const ExtendedTransitionHotelOrderSchema = TransitionHotelOrderSchema.extend({
  checkoutType: z
    .enum(['EXPIRED_CHECKOUT', 'EARLY_CHECKOUT', 'ORDER_CANCEL', '到期退房', '提前退房', '订单取消'])
    .optional(),
  actualCheckOutDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD').optional(),
});

@Controller('api/v1')
export class LeaseExtensionsController {
  constructor(private readonly service: QftLeaseExtensionsService) {}

  // ============================================================================
  // 1. 巡房管理
  // ============================================================================
  @Get('patrol/overview')
  @RequirePermission('lease:patrol:view')
  getPatrolOverview(
    @CurrentTenant() tenant: TenantContext,
    @Query('status') status?: string,
    @Query('keyword') keyword?: string,
    @Query('ruleMode') ruleMode?: string,
    @Query('butlerMemberId') butlerMemberId?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('triggerMode') triggerMode?: string,
    @Query('resultStatus') resultStatus?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('statusGroup') statusGroup?: string,
    @Query('butlerCountId', new ParseOptionalUuidPipe('butlerCountId')) butlerCountId?: string,
    @Query('countIncludeFrozen') countIncludeFrozen?: string,
    @Query('countStoreId', new ParseOptionalUuidPipe('countStoreId')) countStoreId?: string,
  ) {
    return this.service.listPatrolOverview(tenant, {
      status,
      keyword,
      ruleMode,
      butlerMemberId,
      storeId,
      triggerMode,
      resultStatus,
      startDate,
      endDate,
      statusGroup,
      butlerCountId,
      countIncludeFrozen: countIncludeFrozen === 'true',
      countStoreId,
    });
  }

  @Get('patrol/tasks/export')
  @RequirePermission('lease:patrol:view')
  async exportPatrolTasks(
    @CurrentTenant() tenant: TenantContext,
    @Res() reply: FastifyReply,
    @Query('status') status?: string,
    @Query('keyword') keyword?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('resultStatus') resultStatus?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('statusGroup') statusGroup?: string,
  ) {
    const buffer = await this.service.exportPatrolTasksXlsx(tenant, {
      status,
      keyword,
      storeId,
      resultStatus,
      startDate,
      endDate,
      statusGroup,
    });
    sendExcelReply(reply, `巡房任务台账_${new Date().toISOString().slice(0, 10)}.xlsx`, buffer);
  }

  @Post('patrol/plans')
  @RequirePermission('lease:patrol:operate')
  createPatrolPlan(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreatePatrolPlanSchema))
    body: ReturnType<typeof CreatePatrolPlanSchema.parse>,
  ) {
    return this.service.createPatrolPlan(tenant, body);
  }

  @Post('patrol/rules')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  createPatrolRule(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(UpsertPatrolRuleSchema))
    body: ReturnType<typeof UpsertPatrolRuleSchema.parse>,
  ) {
    return this.service.upsertPatrolRule(tenant, null, body);
  }

  @Patch('patrol/rules/:id')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  updatePatrolRule(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UpsertPatrolRuleSchema))
    body: ReturnType<typeof UpsertPatrolRuleSchema.parse>,
  ) {
    return this.service.upsertPatrolRule(tenant, id, body);
  }

  @Delete('patrol/rules/:id')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  deletePatrolRule(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.deletePatrolRule(tenant, id);
  }

  @Post('patrol/rules/:id/generate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  generatePatrolTasks(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(GeneratePatrolTasksSchema))
    body: ReturnType<typeof GeneratePatrolTasksSchema.parse>,
  ) {
    return this.service.generatePatrolTasksFromRule(tenant, id, body);
  }

  @Post('patrol/tasks')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  createPatrolTask(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreatePatrolTaskSchema))
    body: ReturnType<typeof CreatePatrolTaskSchema.parse>,
  ) {
    return this.service.createPatrolTask(tenant, body);
  }

  @Post('patrol/tasks/:id/complete')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  completePatrolTask(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(CompletePatrolTaskSchema))
    body: ReturnType<typeof CompletePatrolTaskSchema.parse>,
  ) {
    return this.service.completePatrolTask(tenant, id, body);
  }

  @Post('patrol/tasks/:id/change-user')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.PATROL_HOUSE_CHANGE_USER)
  changePatrolTaskUser(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(ChangePatrolUserSchema))
    body: z.infer<typeof ChangePatrolUserSchema>,
  ) {
    return this.service.changePatrolTaskUser(tenant, id, body);
  }

  @Post('patrol/tasks/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  cancelPatrolTask(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(CancelPatrolTaskSchema))
    body: z.infer<typeof CancelPatrolTaskSchema>,
  ) {
    return this.service.cancelPatrolTask(tenant, id, body);
  }

  @Post('patrol/tasks/:id/convert-repair')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE)
  convertPatrolTaskToRepair(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.convertPatrolTaskToRepair(tenant, id);
  }

  @Delete('patrol/tasks/:id')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  deletePatrolTask(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.deletePatrolTask(tenant, id);
  }

  // ============================================================================
  // 2. 批量核验 & 网签备案
  // ============================================================================
  @Get('property-verify/overview')
  @RequirePermission(AUTH_CODES.LEASE_BATCH_CHECK_VIEW)
  listPropertyVerify(
    @CurrentTenant() tenant: TenantContext,
    @Query('verifyStatus') verifyStatus?: string,
    @Query('keyword') keyword?: string,
  ) {
    return this.service.listPropertyVerifyOverview(tenant, { verifyStatus, keyword });
  }

  @Get('property-verify/export')
  @RequirePermission(AUTH_CODES.LEASE_BATCH_CHECK_VIEW)
  async exportPropertyVerify(
    @CurrentTenant() tenant: TenantContext,
    @Res() reply: FastifyReply,
    @Query('verifyStatus') verifyStatus?: string,
    @Query('keyword') keyword?: string,
  ) {
    const buffer = await this.service.exportPropertyVerifyXlsx(tenant, { verifyStatus, keyword });
    sendExcelReply(reply, `房源核验与网签备案_${new Date().toISOString().slice(0, 10)}.xlsx`, buffer);
  }

  @Get('property-verify/rooms/:roomId/readiness')
  @RequirePermission(AUTH_CODES.LEASE_BATCH_CHECK_VIEW)
  getRoomVerifyReadiness(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
  ) {
    return this.service.getRoomVerifyReadiness(tenant, roomId);
  }

  @Post('property-verify/batch')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_BATCH_CHECK_OPERATE)
  batchVerifyProperties(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(BatchVerifyPropertiesSchema))
    body: ReturnType<typeof BatchVerifyPropertiesSchema.parse>,
  ) {
    return this.service.batchVerifyProperties(tenant, body);
  }

  @Post('property-verify/:id/filing')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_BATCH_CHECK_OPERATE)
  filePropertyVerify(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(FilePropertyVerifySchema))
    body: ReturnType<typeof FilePropertyVerifySchema.parse>,
  ) {
    return this.service.filePropertyVerify(tenant, id, body);
  }

  @Delete('property-verify/:id')
  @RequirePermission(AUTH_CODES.LEASE_BATCH_CHECK_OPERATE)
  deletePropertyVerify(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.deletePropertyVerify(tenant, id);
  }

  // ============================================================================
  // 3. 酒店订单 / 日租短租
  // ============================================================================
  @Get('hotel-orders/export')
  @RequirePermission(AUTH_CODES.LEASE_HOTEL_ORDER_VIEW)
  async exportHotelOrders(
    @CurrentTenant() tenant: TenantContext,
    @Res() reply: FastifyReply,
    @Query('orderStatus') orderStatus?: string,
    @Query('channelSource') channelSource?: string,
    @Query('keyword') keyword?: string,
  ) {
    const buffer = await this.service.exportHotelOrdersXlsx(tenant, { orderStatus, channelSource, keyword });
    sendExcelReply(reply, `日租酒店订单_${new Date().toISOString().slice(0, 10)}.xlsx`, buffer);
  }

  @Post('hotel-orders/calculator')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOTEL_ORDER_VIEW)
  calculateHotelOrderPrice(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(HotelOrderCalculatorSchema))
    body: z.infer<typeof HotelOrderCalculatorSchema>,
  ) {
    return this.service.calculateHotelOrderPrice(tenant, body);
  }

  @Get('hotel-orders')
  @RequirePermission(AUTH_CODES.LEASE_HOTEL_ORDER_VIEW)
  listHotelOrders(
    @CurrentTenant() tenant: TenantContext,
    @Query('orderStatus') orderStatus?: string,
    @Query('channelSource') channelSource?: string,
    @Query('keyword') keyword?: string,
  ) {
    return this.service.listHotelOrders(tenant, { orderStatus, channelSource, keyword });
  }

  @Post('hotel-orders')
  @RequirePermission(AUTH_CODES.LEASE_HOTEL_ORDER_OPERATE)
  createHotelOrder(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateHotelOrderSchema))
    body: ReturnType<typeof CreateHotelOrderSchema.parse>,
  ) {
    return this.service.createHotelOrder(tenant, body);
  }

  @Post('hotel-orders/:id/transition')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOTEL_ORDER_OPERATE)
  transitionHotelOrder(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(ExtendedTransitionHotelOrderSchema))
    body: z.infer<typeof ExtendedTransitionHotelOrderSchema>,
  ) {
    return this.service.transitionHotelOrder(tenant, id, body);
  }

  @Delete('hotel-orders/:id')
  @RequirePermission(AUTH_CODES.LEASE_HOTEL_ORDER_OPERATE)
  deleteHotelOrder(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.deleteHotelOrder(tenant, id);
  }
}

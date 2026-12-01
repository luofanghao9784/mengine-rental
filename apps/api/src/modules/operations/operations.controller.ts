import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  AuditPayrollBatchRequestSchema,
  AUTH_CODES,
  writablePii,
  BatchDeleteWorkOrdersSchema,
  ClockAttendanceRequestSchema,
  CloseWeChatComplainRequestSchema,
  CreateAdminApplicationSchema,
  CreateCheckoutSubleaseRequestSchema,
  CreateHrOutingSchema,
  CreateHrWarehouseTxSchema,
  CreateLandlordFeedbackRequestSchema,
  CreatePayrollBatchRequestSchema,
  CreateSystemAnnouncementSchema,
  CreateViewingRequestSchema,
  CreateWeChatComplainRequestSchema,
  CreateWechatLandlordJoinSchema,
  CreateWechatListingRequestSchema,
  CreateWechatReviewSchema,
  CreateWorkOrderRequestSchema,
  DecideAdminApplicationSchema,
  ERROR_CODES,
  ExecuteHrDutySchema,
  FollowUpWechatReviewSchema,
  FollowWechatLandlordJoinSchema,
  PostWorkOrderToFinanceRequestSchema,
  ProcessCheckoutSubleaseRequestSchema,
  ReplyLandlordFeedbackRequestSchema,
  ReturnHrOutingSchema,
  SaveHomepageSettingsSchema,
  SaveWorkbenchViewSchema,
  TransitionWorkOrderRequestSchema,
  UpdateAttendanceRecordRequestSchema,
  UpdateViewingResultRequestSchema,
  UpdateWechatListingRequestSchema,
  UpdateWorkOrderRequestSchema,
  UpsertAttendanceRuleRequestSchema,
  UpsertHrDutySchema,
  UpsertHrWarehouseItemSchema,
  UpsertHrWarehouseSchema,
  UpsertWechatAnnouncementSchema,
} from '@mengine/contracts';
import { buildQftExcelBuffer, EXCEL_MIME_XLSX } from '../../common/excel.util';
import { DomainHttpException, paginated } from '../../common/http-envelope';
import { CurrentTenant, RequirePermission, type TenantContext } from '../../common/tenant.context';
import { ParseOptionalUuidPipe, ZodValidationPipe } from '../../common/zod-validation.pipe';
import { OperationsService, type WorkOrderListFilters } from './operations.service';
import {
  type AdminAppListResult,
  type HrDutiesListResult,
  type HrOutingsListResult,
  type HrWarehouseItemsResult,
  QftAdminWechatService,
  type WechatAnnouncementsListResult,
  type WechatLandlordJoinsResult,
  type WechatReviewsListResult,
} from './qft-admin-wechat.service';
import { WorkbenchService } from './workbench.service';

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

const ExtendedUpdateWorkOrderSchema = UpdateWorkOrderRequestSchema.omit({
  collectCost: true,
  partsCost: true,
}).extend({
  butlerMemberId: z.string().uuid().nullable().optional(),
  collectCost: z.string().max(64).optional(),
  partsCost: z.string().max(64).optional(),
  visitRatingAt: z.string().datetime().nullable().optional(),
  dispatchedAt: z.string().datetime().nullable().optional(),
  tenantCommentText: z.string().max(500).nullable().optional(),
  tenantCommentRating: z.number().int().min(1).max(5).nullable().optional(),
});

function readWorkOrderFilters(input: {
  source?: string;
  kind?: string;
  orderStatus?: string;
  creditPostStatus?: string;
  storeId?: string;
  butlerMemberId?: string;
  keyword?: string;
  categoryCode?: string;
  doorNumber?: string;
  statMonth?: string;
}): WorkOrderListFilters {
  return input;
}

const REPAIR_EXPORT_COLUMNS: Array<[string, string]> = [
  ['维修编号', 'orderNo'],
  ['房源编号', 'houseCode'],
  ['店面', 'storeName'],
  ['物业地址', 'roomLabel'],
  ['登记时间', 'createdAt'],
  ['报修物品', 'repairItemLabel'],
  ['上报事件', 'description'],
  ['维修类型', 'categoryCode'],
  ['业务类型', 'businessTypeLabel'],
  ['责任归属', 'responsibilityLabel'],
  ['登记人', 'registrarLabel'],
  ['期望时间', 'expectedVisitAt'],
  ['客户电话', 'customerPhone'],
  ['维修人员', 'assigneeName'],
  ['任务领取', 'taskClaimLabel'],
  ['进展', 'progressLabel'],
  ['完成时间', 'completedAtLabel'],
  ['收租客费', 'collectCost'],
  ['配件花费', 'partsCost'],
  ['是否交差', 'handbackLabel'],
  ['回访结果', 'visitResultLabel'],
  ['回访时间', 'visitRatingAt'],
  ['审核入账', 'creditPostLabel'],
  ['是否允许直接进门', 'allowDirectEnterLabel'],
  ['派单人', 'dispatcherName'],
  ['派单时间', 'dispatchedAt'],
  ['工单管家', 'butlerName'],
];

const CLEANING_EXPORT_COLUMNS: Array<[string, string]> = [
  ['保洁编号', 'orderNo'],
  ['房源编号', 'houseCode'],
  ['店面', 'storeName'],
  ['物业地址', 'roomLabel'],
  ['户型', 'layoutText'],
  ['登记时间', 'createdAt'],
  ['保洁类型', 'categoryCode'],
  ['保洁详情', 'description'],
  ['业务类型', 'businessTypeLabel'],
  ['责任归属', 'responsibilityLabel'],
  ['登记人', 'registrarLabel'],
  ['期望时间', 'expectedVisitAt'],
  ['客户电话', 'customerPhone'],
  ['保洁人员', 'assigneeName'],
  ['任务领取', 'taskClaimLabel'],
  ['进展', 'progressLabel'],
  ['完成时间', 'completedAtLabel'],
  ['收租客费', 'collectCost'],
  ['是否交差', 'handbackLabel'],
  ['回访结果', 'visitResultLabel'],
  ['回访时间', 'visitRatingAt'],
  ['审核入账', 'creditPostLabel'],
  ['是否允许直接进门', 'allowDirectEnterLabel'],
  ['派单人', 'dispatcherName'],
  ['派单时间', 'dispatchedAt'],
  ['工单管家', 'butlerName'],
];

const UpsertShiftPlanSchema = z.object({
  memberId: z.string().uuid().nullable().optional(),
  staffName: writablePii(z.string().min(1).max(80)),
  storeId: z.string().uuid().nullable().optional(),
  shiftDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD').optional(),
  shiftType: z.enum(['MORNING', 'AFTERNOON', 'NIGHT', 'FULL_DAY']).default('FULL_DAY'),
  startTime: z.string().regex(/^\d{2}:\d{2}$/, 'Must be HH:MM').default('09:00'),
  endTime: z.string().regex(/^\d{2}:\d{2}$/, 'Must be HH:MM').default('18:00'),
  maxOrders: z.number().int().min(1).max(200).default(10),
  workOrderKinds: z.array(z.enum(['REPAIR', 'CLEANING', 'PATROL'])).default(['REPAIR', 'CLEANING']),
  isActive: z.boolean().default(true),
  remark: z.string().max(300).nullable().optional(),
});

const UpdateShiftPlanSchema = UpsertShiftPlanSchema.partial();

@Controller('api/v1')
export class OperationsController {
  constructor(
    private readonly operationsService: OperationsService,
    private readonly workbenchService: WorkbenchService,
    private readonly qftAdminWechatService: QftAdminWechatService,
  ) {}

  // ============================================================================
  // Omni-channel Work Orders (Repair / Cleaning / Patrol)
  // ============================================================================
  @Get('work-orders/form-members')
  @RequirePermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE)
  listWorkOrderFormMembers(
    @CurrentTenant() tenant: TenantContext,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
  ) {
    return this.operationsService.listWorkOrderFormMembers(tenant, storeId);
  }

  @Get('work-orders/summary')
  @RequirePermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE)
  getWorkOrderSummary(
    @CurrentTenant() tenant: TenantContext,
    @Query('source') source?: string,
    @Query('kind') kind?: string,
    @Query('orderStatus') orderStatus?: string,
    @Query('creditPostStatus') creditPostStatus?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('butlerMemberId', new ParseOptionalUuidPipe('butlerMemberId')) butlerMemberId?: string,
    @Query('keyword') keyword?: string,
    @Query('categoryCode') categoryCode?: string,
    @Query('doorNumber') doorNumber?: string,
    @Query('statMonth') statMonth?: string,
  ) {
    return this.operationsService.getWorkOrderSummary(
      tenant,
      readWorkOrderFilters({
        source,
        kind,
        orderStatus,
        creditPostStatus,
        storeId,
        butlerMemberId,
        keyword,
        categoryCode,
        doorNumber,
        statMonth,
      }),
    );
  }

  @Get('work-orders/export')
  @RequirePermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE)
  async exportWorkOrders(
    @CurrentTenant() tenant: TenantContext,
    @Res() reply: FastifyReply,
    @Query('source') source?: string,
    @Query('kind') kind?: string,
    @Query('orderStatus') orderStatus?: string,
    @Query('creditPostStatus') creditPostStatus?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('butlerMemberId', new ParseOptionalUuidPipe('butlerMemberId')) butlerMemberId?: string,
    @Query('keyword') keyword?: string,
    @Query('categoryCode') categoryCode?: string,
    @Query('doorNumber') doorNumber?: string,
    @Query('statMonth') statMonth?: string,
  ) {
    const filters = readWorkOrderFilters({
      source,
      kind,
      orderStatus,
      creditPostStatus,
      storeId,
      butlerMemberId,
      keyword,
      categoryCode,
      doorNumber,
      statMonth,
    });
    const pageSize = 100;
    const first = await this.operationsService.listWorkOrders(tenant, filters, 1, pageSize);
    const items = [...first.items];
    let page = 2;
    while (items.length < first.total && page <= 100) {
      const next = await this.operationsService.listWorkOrders(tenant, filters, page, pageSize);
      if (next.items.length === 0) break;
      items.push(...next.items);
      page += 1;
    }
    if (items.length < first.total) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '导出条数超过上限');
    }
    const columns = kind === 'CLEANING' ? CLEANING_EXPORT_COLUMNS : REPAIR_EXPORT_COLUMNS;
    const rows = items.map((item) =>
      columns.map(([, key]) => {
        const value = (item as Record<string, unknown>)[key];
        if (value == null) return '';
        return String(value);
      }),
    );
    const buffer = buildQftExcelBuffer(
      columns.map(([label]) => label),
      rows,
      '第1页',
    );
    const fileName = encodeURIComponent(`维修保洁_${new Date().toISOString().slice(0, 10)}.xlsx`);
    reply
      .header('Content-Type', EXCEL_MIME_XLSX)
      .header('Content-Disposition', `attachment; filename*=UTF-8''${fileName}`)
      .send(buffer);
  }

  @Get('work-orders/shift-plans')
  @RequirePermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE)
  listWorkOrderShiftPlans(@CurrentTenant() tenant: TenantContext) {
    return this.operationsService.listWorkOrderShiftPlans(tenant);
  }

  @Post('work-orders/shift-plans')
  @RequirePermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE)
  createWorkOrderShiftPlan(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(UpsertShiftPlanSchema))
    body: z.infer<typeof UpsertShiftPlanSchema>,
  ) {
    return this.operationsService.createWorkOrderShiftPlan(tenant, body);
  }

  @Put('work-orders/shift-plans/:planId')
  @RequirePermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE)
  updateWorkOrderShiftPlan(
    @CurrentTenant() tenant: TenantContext,
    @Param('planId', ParseUUIDPipe) planId: string,
    @Body(new ZodValidationPipe(UpdateShiftPlanSchema))
    body: z.infer<typeof UpdateShiftPlanSchema>,
  ) {
    return this.operationsService.updateWorkOrderShiftPlan(tenant, planId, body);
  }

  @Delete('work-orders/shift-plans/:planId')
  @RequirePermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE)
  deleteWorkOrderShiftPlan(
    @CurrentTenant() tenant: TenantContext,
    @Param('planId', ParseUUIDPipe) planId: string,
  ) {
    return this.operationsService.deleteWorkOrderShiftPlan(tenant, planId);
  }

  @Post('work-orders/batch-delete')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE)
  batchDeleteWorkOrders(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(BatchDeleteWorkOrdersSchema))
    body: ReturnType<typeof BatchDeleteWorkOrdersSchema.parse>,
  ) {
    return this.operationsService.batchDeleteWorkOrders(tenant, body.orderIds);
  }

  @Get('work-orders')
  @RequirePermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE)
  async listWorkOrders(
    @CurrentTenant() tenant: TenantContext,
    @Query('source') source?: string,
    @Query('kind') kind?: string,
    @Query('orderStatus') orderStatus?: string,
    @Query('creditPostStatus') creditPostStatus?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('butlerMemberId', new ParseOptionalUuidPipe('butlerMemberId')) butlerMemberId?: string,
    @Query('keyword') keyword?: string,
    @Query('categoryCode') categoryCode?: string,
    @Query('doorNumber') doorNumber?: string,
    @Query('statMonth') statMonth?: string,
    @Query('page') pageStr?: string,
    @Query('pageSize') pageSizeStr?: string,
  ) {
    const page = parsePositiveIntQuery(pageStr, 1, 'page');
    const pageSize = Math.min(100, parsePositiveIntQuery(pageSizeStr, 20, 'pageSize'));
    const { items, total } = await this.operationsService.listWorkOrders(
      tenant,
      readWorkOrderFilters({
        source,
        kind,
        orderStatus,
        creditPostStatus,
        storeId,
        butlerMemberId,
        keyword,
        categoryCode,
        doorNumber,
        statMonth,
      }),
      page,
      pageSize,
    );
    return paginated(items, page, pageSize, total);
  }

  @Post('work-orders')
  @RequirePermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE)
  createWorkOrder(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateWorkOrderRequestSchema))
    body: ReturnType<typeof CreateWorkOrderRequestSchema.parse>,
  ) {
    return this.operationsService.createWorkOrder(tenant, body);
  }

  @Patch('work-orders/:orderId')
  @RequirePermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE)
  updateWorkOrder(
    @CurrentTenant() tenant: TenantContext,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body(new ZodValidationPipe(ExtendedUpdateWorkOrderSchema))
    body: z.infer<typeof ExtendedUpdateWorkOrderSchema>,
  ) {
    return this.operationsService.updateWorkOrder(tenant, orderId, body);
  }

  @Delete('work-orders/:orderId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE)
  async deleteWorkOrder(@CurrentTenant() tenant: TenantContext, @Param('orderId', ParseUUIDPipe) orderId: string) {
    await this.operationsService.deleteWorkOrder(tenant, orderId);
  }

  @Post('work-orders/:orderId/reissue-pre-audit')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE)
  reissuePreAudit(
    @CurrentTenant() tenant: TenantContext,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.operationsService.reissuePreAudit(tenant, orderId);
  }

  @Post('work-orders/:orderId/transition')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE)
  transitionWorkOrder(
    @CurrentTenant() tenant: TenantContext,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body(new ZodValidationPipe(TransitionWorkOrderRequestSchema))
    body: ReturnType<typeof TransitionWorkOrderRequestSchema.parse>,
  ) {
    return this.operationsService.transitionWorkOrder(tenant, orderId, body);
  }

  @Post('work-orders/:orderId/post-to-finance')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE)
  postWorkOrderToFinance(
    @CurrentTenant() tenant: TenantContext,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body(new ZodValidationPipe(PostWorkOrderToFinanceRequestSchema))
    body: ReturnType<typeof PostWorkOrderToFinanceRequestSchema.parse>,
  ) {
    if (!tenant.isSuperManager && !tenant.authCodes.includes(AUTH_CODES.FINANCE_BILL_CREATE)) {
      throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '缺少财务账单权限，不能入账');
    }
    return this.operationsService.postWorkOrderToFinance(tenant, orderId, body);
  }

  // ============================================================================
  // WeChat Services (Complains / Viewings / Checkout & Sublease Requests)
  // ============================================================================
  @Get('wechat/complains')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  listComplains(@CurrentTenant() tenant: TenantContext, @Query('complainKind') complainKind?: string) {
    return this.operationsService.listComplains(tenant, complainKind);
  }

  @Post('wechat/complains')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  createComplain(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateWeChatComplainRequestSchema))
    body: ReturnType<typeof CreateWeChatComplainRequestSchema.parse>,
  ) {
    return this.operationsService.createComplain(tenant, body);
  }

  @Post('wechat/complains/:id/handle')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE)
  handleComplain(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.operationsService.handleComplain(tenant, id);
  }

  @Post('wechat/complains/:id/close')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE)
  closeComplain(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(CloseWeChatComplainRequestSchema))
    body: ReturnType<typeof CloseWeChatComplainRequestSchema.parse>,
  ) {
    return this.operationsService.closeComplain(tenant, id, body.visitResultText);
  }

  @Get('wechat/viewings')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  listViewings(@CurrentTenant() tenant: TenantContext) {
    return this.operationsService.listViewings(tenant);
  }

  @Post('wechat/viewings')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  createViewing(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateViewingRequestSchema))
    body: ReturnType<typeof CreateViewingRequestSchema.parse>,
  ) {
    return this.operationsService.createViewing(tenant, body);
  }

  @Post('wechat/viewings/:id/result')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  updateViewingResult(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UpdateViewingResultRequestSchema))
    body: ReturnType<typeof UpdateViewingResultRequestSchema.parse>,
  ) {
    return this.operationsService.updateViewingResult(tenant, id, body.resultCode, body.resultRemark);
  }

  @Post('wechat/viewings/:id/issue-temp-password')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.IOT_DEVICE_MANAGE)
  issueViewingTempPassword(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.operationsService.issueViewingTempPassword(tenant, id);
  }

  @Get('wechat/checkout-requests')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  listCheckoutRequests(@CurrentTenant() tenant: TenantContext) {
    return this.operationsService.listCheckoutSubleaseRequests(tenant);
  }

  @Post('wechat/checkout-requests')
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_VIEW)
  createCheckoutRequest(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateCheckoutSubleaseRequestSchema))
    body: ReturnType<typeof CreateCheckoutSubleaseRequestSchema.parse>,
  ) {
    return this.operationsService.createCheckoutSubleaseRequest(tenant, body);
  }

  @Post('wechat/checkout-requests/:id/process')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.CONTRACT_TREATY_CHECKOUT)
  processCheckoutRequest(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(ProcessCheckoutSubleaseRequestSchema))
    body: ReturnType<typeof ProcessCheckoutSubleaseRequestSchema.parse>,
  ) {
    return this.operationsService.processCheckoutSubleaseRequest(tenant, id, body);
  }

  @Get('wechat/payments')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_VIEW)
  listWechatPayments(
    @CurrentTenant() tenant: TenantContext,
    @Query('channel') channel?: string,
    @Query('auditStatus') auditStatus?: string,
    @Query('keyword') keyword?: string,
  ) {
    return this.operationsService.listWechatPayments(tenant, { channel, auditStatus, keyword });
  }

  @Get('wechat/landlord-feedbacks')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  listLandlordFeedbacks(
    @CurrentTenant() tenant: TenantContext,
    @Query('status') status?: string,
    @Query('category') category?: string,
    @Query('keyword') keyword?: string,
  ) {
    return this.operationsService.listLandlordFeedbacks(tenant, { status, category, keyword });
  }

  @Post('wechat/landlord-feedbacks')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  createLandlordFeedback(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateLandlordFeedbackRequestSchema))
    body: ReturnType<typeof CreateLandlordFeedbackRequestSchema.parse>,
  ) {
    return this.operationsService.createLandlordFeedback(tenant, body);
  }

  @Post('wechat/landlord-feedbacks/:id/reply')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE)
  replyLandlordFeedback(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(ReplyLandlordFeedbackRequestSchema))
    body: ReturnType<typeof ReplyLandlordFeedbackRequestSchema.parse>,
  ) {
    return this.operationsService.replyLandlordFeedback(tenant, id, body);
  }

  @Delete('wechat/landlord-feedbacks/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE)
  deleteLandlordFeedback(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.operationsService.deleteLandlordFeedback(tenant, id);
  }

  @Get('wechat/listings')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  listWechatListings(
    @CurrentTenant() tenant: TenantContext,
    @Query('publishStatus') publishStatus?: string,
    @Query('channel') channel?: string,
    @Query('keyword') keyword?: string,
  ) {
    return this.operationsService.listWechatListings(tenant, { publishStatus, channel, keyword });
  }

  @Post('wechat/listings')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  createWechatListing(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateWechatListingRequestSchema))
    body: ReturnType<typeof CreateWechatListingRequestSchema.parse>,
  ) {
    return this.operationsService.createWechatListing(tenant, body);
  }

  @Patch('wechat/listings/:id')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  updateWechatListing(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UpdateWechatListingRequestSchema))
    body: ReturnType<typeof UpdateWechatListingRequestSchema.parse>,
  ) {
    return this.operationsService.updateWechatListing(tenant, id, body);
  }

  @Delete('wechat/listings/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  deleteWechatListing(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.operationsService.deleteWechatListing(tenant, id);
  }

  // ============================================================================
  // HR Overview, Attendance & 3-Split Payroll Engine
  // ============================================================================
  @Get('hr/overview')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  getHrOverview(@CurrentTenant() tenant: TenantContext) {
    return this.operationsService.getHrOverview(tenant.companyId);
  }

  @Get('hr/attendance/rules')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  getAttendanceRules(@CurrentTenant() tenant: TenantContext) {
    return this.operationsService.getAttendanceRules(tenant.companyId);
  }

  @Put('hr/attendance/rules')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  upsertAttendanceRules(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(UpsertAttendanceRuleRequestSchema))
    body: ReturnType<typeof UpsertAttendanceRuleRequestSchema.parse>,
  ) {
    return this.operationsService.upsertAttendanceRules(tenant, body);
  }

  @Get('hr/attendance')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  getAttendanceDashboard(
    @CurrentTenant() tenant: TenantContext,
    @Query('month') month?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('memberId', new ParseOptionalUuidPipe('memberId')) memberId?: string,
    @Query('status') status?: string,
  ) {
    return this.operationsService.getAttendanceDashboard(tenant.companyId, { month, storeId, memberId, status });
  }

  @Post('hr/attendance/clock')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  clockAttendance(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(ClockAttendanceRequestSchema))
    body: ReturnType<typeof ClockAttendanceRequestSchema.parse>,
  ) {
    return this.operationsService.clockAttendance(tenant, body);
  }

  @Patch('hr/attendance/:id')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  updateAttendanceRecord(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UpdateAttendanceRecordRequestSchema))
    body: ReturnType<typeof UpdateAttendanceRecordRequestSchema.parse>,
  ) {
    return this.operationsService.updateAttendanceRecord(tenant.companyId, id, body);
  }

  @Get('hr/payrolls')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  listPayrolls(@CurrentTenant() tenant: TenantContext, @Query('salaryMonth') salaryMonth?: string) {
    return this.operationsService.listPayrolls(tenant.companyId, salaryMonth);
  }

  @Post('hr/payrolls')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  createPayrollBatch(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreatePayrollBatchRequestSchema))
    body: ReturnType<typeof CreatePayrollBatchRequestSchema.parse>,
  ) {
    return this.operationsService.createPayrollBatch(tenant.companyId, body);
  }

  @Post('hr/payrolls/:id/audit')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  auditPayrollBatch(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(AuditPayrollBatchRequestSchema))
    body: ReturnType<typeof AuditPayrollBatchRequestSchema.parse>,
  ) {
    return this.operationsService.auditPayrollBatch(tenant.companyId, id, body.stage, body.decision);
  }

  // ============================================================================
  // QFT Boss Dashboard & Analytics Reports
  // ============================================================================
  @Get('reports/dashboard')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  getDashboardData(@CurrentTenant() tenant: TenantContext) {
    return this.operationsService.getDashboardData(tenant);
  }

  @Get('reports/summary')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_VIEW)
  getReportsSummary(
    @CurrentTenant() tenant: TenantContext,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('businessType') businessType?: string,
    @Query('salesmanMemberId', new ParseOptionalUuidPipe('salesmanMemberId')) salesmanMemberId?: string,
  ) {
    return this.operationsService.getReportsSummary(tenant, { startDate, endDate, storeId, businessType, salesmanMemberId });
  }

  @Get('reports/operation-analytics')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_VIEW)
  getOperationAnalytics(
    @CurrentTenant() tenant: TenantContext,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('businessType') businessType?: string,
    @Query('keyword') keyword?: string,
  ) {
    return this.operationsService.getOperationAnalytics(tenant, { storeId, businessType, keyword });
  }

  // ============================================================================
  // QFT 1:1 Workbench Overview, Role/Custom Views, Home Settings, Announcements & Todos
  // ============================================================================
  @Get('workbench/overview')
  getWorkbenchOverview(
    @CurrentTenant() tenant: TenantContext,
    @Query('role') role?: string,
    @Query('futureRecvDays') futureRecvDaysStr?: string,
    @Query('futurePayDays') futurePayDaysStr?: string,
  ) {
    return this.workbenchService.getOverview(tenant, {
      role,
      futureRecvDays: futureRecvDaysStr ? Number(futureRecvDaysStr) : undefined,
      futurePayDays: futurePayDaysStr ? Number(futurePayDaysStr) : undefined,
    });
  }

  @Get('workbench/views')
  listWorkbenchViews(@CurrentTenant() tenant: TenantContext) {
    return this.workbenchService.listViews(tenant);
  }

  @Post('workbench/views')
  createWorkbenchView(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(SaveWorkbenchViewSchema))
    body: ReturnType<typeof SaveWorkbenchViewSchema.parse>,
  ) {
    return this.workbenchService.createCustomView(tenant, body);
  }

  @Put('workbench/views/:viewKey')
  saveWorkbenchView(
    @CurrentTenant() tenant: TenantContext,
    @Param('viewKey') viewKey: string,
    @Body(new ZodValidationPipe(SaveWorkbenchViewSchema))
    body: ReturnType<typeof SaveWorkbenchViewSchema.parse>,
  ) {
    return this.workbenchService.saveView(tenant, viewKey, body);
  }

  @Delete('workbench/views/:id')
  deleteWorkbenchView(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.workbenchService.deleteCustomView(tenant, id);
  }

  @Get('workbench/home-settings')
  getWorkbenchHomeSettings(@CurrentTenant() tenant: TenantContext) {
    return this.workbenchService.getHomeSettings(tenant);
  }

  @Put('workbench/home-settings')
  saveWorkbenchHomeSettings(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(SaveHomepageSettingsSchema))
    body: ReturnType<typeof SaveHomepageSettingsSchema.parse>,
  ) {
    return this.workbenchService.saveHomeSettings(tenant, body);
  }

  @Post('workbench/announcements')
  createWorkbenchAnnouncement(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateSystemAnnouncementSchema))
    body: ReturnType<typeof CreateSystemAnnouncementSchema.parse>,
  ) {
    return this.workbenchService.createAnnouncement(tenant, body);
  }

  @Delete('workbench/announcements/:id')
  deleteWorkbenchAnnouncement(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.workbenchService.deleteAnnouncement(tenant, id);
  }

  @Post('workbench/todos/:id/read')
  @HttpCode(HttpStatus.OK)
  markWorkbenchTodoRead(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('source') source?: string,
  ) {
    return this.workbenchService.markTodoRead(tenant, id, source);
  }

  @Delete('workbench/todos/:id')
  deleteWorkbenchTodo(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('source') source?: string,
  ) {
    return this.workbenchService.deleteTodo(tenant, id, source);
  }

  // ==========================================================================
  // WAVE 1: 审批中心 · 申请管理 (考勤/报销/采购/其他)
  // ==========================================================================
  @Get('approvals/applications')
  @RequirePermission(AUTH_CODES.APPROVAL_BUSINESS_VIEW)
  listAdminApplications(
    @CurrentTenant() tenant: TenantContext,
    @Query('category') category?: string,
    @Query('status') status?: string,
    @Query('scope') scope?: string,
    @Query('keyword') keyword?: string,
  ): Promise<AdminAppListResult> {
    return this.qftAdminWechatService.listAdminApplications(tenant, { category, status, scope, keyword });
  }

  @Post('approvals/applications')
  createAdminApplication(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateAdminApplicationSchema))
    body: ReturnType<typeof CreateAdminApplicationSchema.parse>,
  ) {
    return this.qftAdminWechatService.createAdminApplication(tenant, body);
  }

  @Post('approvals/applications/:id/decide')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.APPROVAL_BUSINESS_DECIDE)
  decideAdminApplication(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(DecideAdminApplicationSchema))
    body: ReturnType<typeof DecideAdminApplicationSchema.parse>,
  ) {
    return this.qftAdminWechatService.decideAdminApplication(tenant, id, body);
  }

  @Delete('approvals/applications/:id')
  @RequirePermission(AUTH_CODES.APPROVAL_BUSINESS_DECIDE)
  deleteAdminApplication(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.qftAdminWechatService.deleteAdminApplication(tenant, id);
  }

  // ==========================================================================
  // WAVE 1: 人事行政 · 工作职责
  // ==========================================================================
  @Get('hr/duties')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  listHrDuties(
    @CurrentTenant() tenant: TenantContext,
    @Query('positionId', new ParseOptionalUuidPipe('positionId')) positionId?: string,
    @Query('dutyCategory') dutyCategory?: string,
    @Query('keyword') keyword?: string,
  ): Promise<HrDutiesListResult> {
    return this.qftAdminWechatService.listHrDuties(tenant.companyId, { positionId, dutyCategory, keyword });
  }

  @Post('hr/duties')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  createHrDuty(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(UpsertHrDutySchema))
    body: ReturnType<typeof UpsertHrDutySchema.parse>,
  ) {
    return this.qftAdminWechatService.upsertHrDuty(tenant, null, body);
  }

  @Patch('hr/duties/:id')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  updateHrDuty(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UpsertHrDutySchema))
    body: ReturnType<typeof UpsertHrDutySchema.parse>,
  ) {
    return this.qftAdminWechatService.upsertHrDuty(tenant, id, body);
  }

  @Post('hr/duties/:id/execute')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  executeHrDuty(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(ExecuteHrDutySchema))
    body: ReturnType<typeof ExecuteHrDutySchema.parse>,
  ) {
    return this.qftAdminWechatService.executeHrDuty(tenant, id, body);
  }

  @Delete('hr/duties/:id')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  deleteHrDuty(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.qftAdminWechatService.deleteHrDuty(tenant.companyId, id);
  }

  // ==========================================================================
  // WAVE 1: 人事行政 · 出门管理
  // ==========================================================================
  @Get('hr/outings/export')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  async exportHrOutings(
    @CurrentTenant() tenant: TenantContext,
    @Res() reply: FastifyReply,
    @Query('status') status?: string,
    @Query('outingType') outingType?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('keyword') keyword?: string,
  ) {
    const buffer = await this.qftAdminWechatService.exportHrOutingsXlsx(tenant.companyId, {
      status,
      outingType,
      storeId,
      keyword,
    });
    const fileName = encodeURIComponent(`出门外勤台账_${new Date().toISOString().slice(0, 10)}.xlsx`);
    reply
      .header('Content-Type', EXCEL_MIME_XLSX)
      .header('Content-Disposition', `attachment; filename*=UTF-8''${fileName}`)
      .send(buffer);
  }

  @Get('hr/outings')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  listHrOutings(
    @CurrentTenant() tenant: TenantContext,
    @Query('status') status?: string,
    @Query('outingType') outingType?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('keyword') keyword?: string,
  ): Promise<HrOutingsListResult> {
    return this.qftAdminWechatService.listHrOutings(tenant.companyId, { status, outingType, storeId, keyword });
  }

  @Post('hr/outings')
  createHrOuting(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateHrOutingSchema))
    body: ReturnType<typeof CreateHrOutingSchema.parse>,
  ) {
    return this.qftAdminWechatService.createHrOuting(tenant, body);
  }

  @Post('hr/outings/:id/return')
  @HttpCode(HttpStatus.OK)
  returnHrOuting(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(ReturnHrOutingSchema))
    body: ReturnType<typeof ReturnHrOutingSchema.parse>,
  ) {
    return this.qftAdminWechatService.returnHrOuting(tenant.companyId, id, body);
  }

  @Delete('hr/outings/:id')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  deleteHrOuting(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.qftAdminWechatService.deleteHrOuting(tenant.companyId, id);
  }

  // ==========================================================================
  // WAVE 1: 人事行政 · 库房管理
  // ==========================================================================
  @Get('hr/warehouses')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  listWarehouses(@CurrentTenant() tenant: TenantContext) {
    return this.qftAdminWechatService.listWarehouses(tenant.companyId);
  }

  @Post('hr/warehouses')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  createWarehouse(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(UpsertHrWarehouseSchema))
    body: ReturnType<typeof UpsertHrWarehouseSchema.parse>,
  ) {
    return this.qftAdminWechatService.upsertWarehouse(tenant, null, body);
  }

  @Patch('hr/warehouses/:id')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  updateWarehouse(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UpsertHrWarehouseSchema))
    body: ReturnType<typeof UpsertHrWarehouseSchema.parse>,
  ) {
    return this.qftAdminWechatService.upsertWarehouse(tenant, id, body);
  }

  @Delete('hr/warehouses/:id')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  deleteWarehouse(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.qftAdminWechatService.deleteWarehouse(tenant.companyId, id);
  }

  @Get('hr/warehouse-items/export')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  async exportWarehouseItems(
    @CurrentTenant() tenant: TenantContext,
    @Res() reply: FastifyReply,
    @Query('warehouseId', new ParseOptionalUuidPipe('warehouseId')) warehouseId?: string,
    @Query('goodsType') goodsType?: string,
    @Query('lowStockOnly') lowStockOnly?: string,
    @Query('keyword') keyword?: string,
  ) {
    const buffer = await this.qftAdminWechatService.exportWarehouseItemsXlsx(tenant.companyId, {
      warehouseId,
      goodsType,
      lowStockOnly: lowStockOnly === 'true',
      keyword,
    });
    const fileName = encodeURIComponent(`库房物资库存台账_${new Date().toISOString().slice(0, 10)}.xlsx`);
    reply
      .header('Content-Type', EXCEL_MIME_XLSX)
      .header('Content-Disposition', `attachment; filename*=UTF-8''${fileName}`)
      .send(buffer);
  }

  @Get('hr/warehouse-items')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  listWarehouseItems(
    @CurrentTenant() tenant: TenantContext,
    @Query('warehouseId', new ParseOptionalUuidPipe('warehouseId')) warehouseId?: string,
    @Query('goodsType') goodsType?: string,
    @Query('lowStockOnly') lowStockOnly?: string,
    @Query('keyword') keyword?: string,
  ): Promise<HrWarehouseItemsResult> {
    return this.qftAdminWechatService.listWarehouseItems(tenant.companyId, {
      warehouseId,
      goodsType,
      lowStockOnly: lowStockOnly === 'true',
      keyword,
    });
  }

  @Post('hr/warehouse-items')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  createWarehouseItem(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(UpsertHrWarehouseItemSchema))
    body: ReturnType<typeof UpsertHrWarehouseItemSchema.parse>,
  ) {
    return this.qftAdminWechatService.upsertWarehouseItem(tenant, null, body);
  }

  @Patch('hr/warehouse-items/:id')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  updateWarehouseItem(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UpsertHrWarehouseItemSchema))
    body: ReturnType<typeof UpsertHrWarehouseItemSchema.parse>,
  ) {
    return this.qftAdminWechatService.upsertWarehouseItem(tenant, id, body);
  }

  @Delete('hr/warehouse-items/:id')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  deleteWarehouseItem(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.qftAdminWechatService.deleteWarehouseItem(tenant.companyId, id);
  }

  @Get('hr/warehouse-txs')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  listWarehouseTxs(
    @CurrentTenant() tenant: TenantContext,
    @Query('warehouseId', new ParseOptionalUuidPipe('warehouseId')) warehouseId?: string,
  ) {
    return this.qftAdminWechatService.listWarehouseTxs(tenant.companyId, warehouseId);
  }

  @Post('hr/warehouse-txs')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  createWarehouseTx(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateHrWarehouseTxSchema))
    body: ReturnType<typeof CreateHrWarehouseTxSchema.parse>,
  ) {
    return this.qftAdminWechatService.createWarehouseTx(tenant, body);
  }

  // ==========================================================================
  // WAVE 1: 微信管理 · 微信公告 / 房东加盟 / 评价管理
  // ==========================================================================
  @Get('wechat/announcements')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  listWechatAnnouncements(
    @CurrentTenant() tenant: TenantContext,
    @Query('audience') audience?: string,
    @Query('status') status?: string,
    @Query('keyword') keyword?: string,
  ): Promise<WechatAnnouncementsListResult> {
    return this.qftAdminWechatService.listWechatAnnouncements(tenant.companyId, { audience, status, keyword });
  }

  @Post('wechat/announcements')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  createWechatAnnouncement(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(UpsertWechatAnnouncementSchema))
    body: ReturnType<typeof UpsertWechatAnnouncementSchema.parse>,
  ) {
    return this.qftAdminWechatService.upsertWechatAnnouncement(tenant, null, body);
  }

  @Patch('wechat/announcements/:id')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  updateWechatAnnouncement(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UpsertWechatAnnouncementSchema))
    body: ReturnType<typeof UpsertWechatAnnouncementSchema.parse>,
  ) {
    return this.qftAdminWechatService.upsertWechatAnnouncement(tenant, id, body);
  }

  @Delete('wechat/announcements/:id')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  deleteWechatAnnouncement(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.qftAdminWechatService.deleteWechatAnnouncement(tenant.companyId, id);
  }

  @Get('wechat/landlord-joins')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  listWechatLandlordJoins(
    @CurrentTenant() tenant: TenantContext,
    @Query('status') status?: string,
    @Query('joinMethod') joinMethod?: string,
    @Query('keyword') keyword?: string,
  ): Promise<WechatLandlordJoinsResult> {
    return this.qftAdminWechatService.listWechatLandlordJoins(tenant, { status, joinMethod, keyword });
  }

  @Post('wechat/landlord-joins')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  createWechatLandlordJoin(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateWechatLandlordJoinSchema))
    body: ReturnType<typeof CreateWechatLandlordJoinSchema.parse>,
  ) {
    return this.qftAdminWechatService.createWechatLandlordJoin(tenant, body);
  }

  @Post('wechat/landlord-joins/:id/follow')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  followWechatLandlordJoin(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(FollowWechatLandlordJoinSchema))
    body: ReturnType<typeof FollowWechatLandlordJoinSchema.parse>,
  ) {
    return this.qftAdminWechatService.followWechatLandlordJoin(tenant, id, body);
  }

  @Post('wechat/landlord-joins/:id/convert-reserve')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  convertLandlordJoinToReserve(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.qftAdminWechatService.convertLandlordJoinToReserve(tenant, id);
  }

  @Delete('wechat/landlord-joins/:id')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  deleteWechatLandlordJoin(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.qftAdminWechatService.deleteWechatLandlordJoin(tenant, id);
  }

  @Get('wechat/reviews')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  listWechatReviews(
    @CurrentTenant() tenant: TenantContext,
    @Query('sceneType') sceneType?: string,
    @Query('lowScoreOnly') lowScoreOnly?: string,
    @Query('followStatus') followStatus?: string,
    @Query('keyword') keyword?: string,
  ): Promise<WechatReviewsListResult> {
    return this.qftAdminWechatService.listWechatReviews(tenant, {
      sceneType,
      lowScoreOnly: lowScoreOnly === 'true',
      followStatus,
      keyword,
    });
  }

  @Post('wechat/reviews')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  createWechatReview(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateWechatReviewSchema))
    body: ReturnType<typeof CreateWechatReviewSchema.parse>,
  ) {
    return this.qftAdminWechatService.createWechatReview(tenant, body);
  }

  @Post('wechat/reviews/:id/follow-up')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  followUpWechatReview(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(FollowUpWechatReviewSchema))
    body: ReturnType<typeof FollowUpWechatReviewSchema.parse>,
  ) {
    return this.qftAdminWechatService.followUpWechatReview(tenant, id, body.followNote);
  }

  @Delete('wechat/reviews/:id')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  deleteWechatReview(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.qftAdminWechatService.deleteWechatReview(tenant, id);
  }
}

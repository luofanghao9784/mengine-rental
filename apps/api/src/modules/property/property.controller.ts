import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  AUTH_CODES,
  ERROR_CODES,
  BatchRoomPricingRequestSchema,
  BusinessTypeSchema,
  ConfigScopeTypeSchema,
  CreateCommunityRequestSchema,
  CreateRoomDepositRecordRequestSchema,
  CreateRoomFollowUpRequestSchema,
  CreateRoomMemoRequestSchema,
  CreateRoomQuickAccountingRequestSchema,
  CreateRoomQrUploadTokenRequestSchema,
  GrantCouponRequestSchema,
  ImportRoomsExcelSchema,
  RefundDepositRequestSchema,
  RegisterDepositRequestSchema,
  ReorderRoomMediaRequestSchema,
  SubmitDeliveryApprovalRequestSchema,
  UpdateOperationalFlagsRequestSchema,
  UpdateRoomMediaRequestSchema,
  UpdateRoomMemoRequestSchema,
  UpdateRoomRequestSchema,
  UploadRoomMediaRequestSchema,
  UpsertDeliveryAssetsRequestSchema,
  UpsertRuleRequestSchema,
  UpsertViewPreferenceRequestSchema,
  uuidSchema,
} from '@mengine/contracts';
import { sendExcelReply } from '../../common/excel.util';
import { DomainHttpException, paginated } from '../../common/http-envelope';
import { resolveTenantFromBearer } from '../../common/resolve-tenant-bearer';
import { TenantPrismaService } from '../../common/tenant-prisma.service';
import {
  AllowMediaAccessQuery,
  CurrentTenant,
  Public,
  RequirePermission,
  type TenantContext,
} from '../../common/tenant.context';
import { ParseOptionalUuidPipe, ZodValidationPipe } from '../../common/zod-validation.pipe';
import { assertHasAnyPermission } from './property-staff.service';
import { PropertyService, type RoomListFilters } from './property.service';
import { RoomMediaService } from './room-media.service';
import { normalizeRoomListPage, normalizeRoomListPageSize } from './room-list-pagination';

const FlexibleBodySchema = z.object({}).passthrough();

/**
 * 规则保存默认仍是整份替换；工单基础设置只需要改一个键，
 * 用 mergeRulePayload 让服务端把提交里的键合并进现有 payload，避免清掉同表其它开关。
 */
const UpsertRuleBodySchema = UpsertRuleRequestSchema.extend({
  mergeRulePayload: z.boolean().optional(),
});

/**
 * 列表与统计共用的一层：把 query 上的字符串原样搬进服务层筛选对象。
 * 不做转换、不做缺省，转换（page / pageSize 夹取）只在 `normalizeRoomList*` 里。
 * 加新筛选项时两处都在这里改一次，避免列表有、统计没有。
 */
function roomListFiltersFromQuery(query: RoomListFilters): RoomListFilters {
  return { ...query };
}

const DualRoomCreateSchema = z.object({
  housingId: uuidSchema,
  roomNumber: z.string().min(1).max(32),
  pricingAmount: z.union([z.string(), z.number()]).transform((v) => String(v)),
  floorNumber: z.number().int().nullable().optional(),
  lowPriceAmount: z.union([z.string(), z.number()]).nullable().optional().transform((v) => (v == null ? null : String(v))),
  insideAreaSqm: z.union([z.string(), z.number()]).nullable().optional().transform((v) => (v == null ? null : String(v))),
  orientation: z.string().max(32).nullable().optional(),
  roomTypeName: z.string().max(64).nullable().optional(),
  salesmanMemberId: uuidSchema.nullable().optional(),
  helperMemberId: uuidSchema.nullable().optional(),
  butlerMemberId: uuidSchema.nullable().optional(),
  roomButlerMemberId: uuidSchema.nullable().optional(),
});

const DualDepositRegisterSchema = RegisterDepositRequestSchema.extend({
  helperMemberId: uuidSchema.nullable().optional(),
});

const AssignStaffBodySchema = z.object({
  salesmanMemberId: uuidSchema.nullable().optional(),
  helperMemberId: uuidSchema.nullable().optional(),
  butlerMemberId: uuidSchema.nullable().optional(),
  roomButlerMemberId: uuidSchema.nullable().optional(),
});

const BatchSalesmanBodySchema = z
  .object({
    businessType: BusinessTypeSchema,
    transferSide: z.enum(['LANDLORD', 'ROOM', 'BOTH']).optional(),
    type: z.union([z.literal(1), z.literal(2), z.enum(['LANDLORD', 'ROOM', 'BOTH'])]).optional(),
    oldSalesmanMemberId: uuidSchema,
    newSalesmanMemberId: uuidSchema,
    housingIds: z.array(uuidSchema).min(1, '房源 ID 列表不能为空').max(500).optional(),
    roomIds: z.array(uuidSchema).min(1, '房间 ID 列表不能为空').max(1000).optional(),
  })
  .refine((d) => d.transferSide !== undefined || d.type !== undefined, {
    message: 'transferSide 或 type 必填',
    path: ['transferSide'],
  });

const AssignButlerBodySchema = z.object({
  targetScope: z.enum(['HOUSING', 'ROOM']).optional(),
  businessType: BusinessTypeSchema,
  butlerMemberId: uuidSchema,
  housingId: uuidSchema.nullable().optional(),
  roomId: uuidSchema.nullable().optional(),
  communityId: uuidSchema.nullable().optional(),
  insertType: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  coverType: z.union([z.literal(1), z.literal(2)]).nullable().optional(),
  previousButlerMemberId: uuidSchema.nullable().optional(),
});

const TransferStorePreviewBodySchema = z
  .object({
    transferType: z.union([z.literal(1), z.literal(2)]),
    businessType: BusinessTypeSchema,
    beforeStoreId: uuidSchema,
    beforeGroupId: uuidSchema.nullable().optional(),
    afterStoreId: uuidSchema.optional(),
    afterGroupId: uuidSchema.nullable().optional(),
    housingIds: z.array(uuidSchema).min(1, '房源 ID 列表不能为空').max(500).optional(),
    roomIds: z.array(uuidSchema).min(1, '房间 ID 列表不能为空').optional(),
  })
  .superRefine((d, ctx) => {
    if (d.transferType === 1 && !d.afterStoreId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['afterStoreId'],
        message: '本店转移(transferType=1)必须指定目标门店(afterStoreId)',
      });
    }
    if (d.transferType === 2) {
      if (!d.beforeGroupId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['beforeGroupId'],
          message: '本组转移(transferType=2)必须指定原分组(beforeGroupId)',
        });
      }
      if (!d.afterGroupId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['afterGroupId'],
          message: '本组转移(transferType=2)必须指定目标分组(afterGroupId)',
        });
      }
    }
  });

@Controller('api/v1')
export class PropertyController {
  constructor(
    private readonly propertyService: PropertyService,
    private readonly roomMediaService: RoomMediaService,
    private readonly tenantPrisma: TenantPrismaService,
  ) {}

  @Get('properties/communities')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  listCommunities(
    @CurrentTenant() tenant: TenantContext,
    @Query('cityId', new ParseOptionalUuidPipe('cityId')) cityId?: string,
    @Query('keyword') keyword?: string,
  ) {
    return this.propertyService.listCommunities(tenant.companyId, { cityId, keyword });
  }

  @Post('properties/communities')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  createCommunity(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateCommunityRequestSchema))
    body: ReturnType<typeof CreateCommunityRequestSchema.parse>,
  ) {
    return this.propertyService.createCommunity(tenant.companyId, body);
  }

  @Get('leasing/sets/default/:businessType')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  getDefaultLeaseSettings(
    @CurrentTenant() tenant: TenantContext,
    @Param('businessType') businessType: string,
  ) {
    const parsedBiz = BusinessTypeSchema.parse(businessType);
    return this.propertyService.getDefaultLeaseSettings(tenant, parsedBiz);
  }

  // ---- F3: Butler Management (static routes MUST precede :id) ----
  @Get('butlers/records')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  listHousingButlerRecords(
    @CurrentTenant() tenant: TenantContext,
    @Query('housingId', new ParseOptionalUuidPipe('housingId')) housingId?: string,
    @Query('roomId', new ParseOptionalUuidPipe('roomId')) roomId?: string,
  ) {
    assertHasAnyPermission(tenant, [
      AUTH_CODES.ADD_WHOLE_BURLER,
      AUTH_CODES.ADD_JOINT_BURLER,
      AUTH_CODES.ADD_FOCUS_BURLER,
    ]);
    return this.propertyService.listButlerRecords(tenant, 'HOUSING', { housingId, roomId });
  }

  @Get('butlers/room/records')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  listRoomButlerRecords(
    @CurrentTenant() tenant: TenantContext,
    @Query('roomId', new ParseOptionalUuidPipe('roomId')) roomId?: string,
    @Query('housingId', new ParseOptionalUuidPipe('housingId')) housingId?: string,
  ) {
    assertHasAnyPermission(tenant, [
      AUTH_CODES.ADD_WHOLE_BURLER,
      AUTH_CODES.ADD_JOINT_BURLER,
      AUTH_CODES.ADD_FOCUS_BURLER,
    ]);
    return this.propertyService.listButlerRecords(tenant, 'ROOM', { roomId, housingId });
  }

  @Get('butlers/records/room/:roomId')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  listRoomButlerRecordsByPath(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
  ) {
    assertHasAnyPermission(tenant, [
      AUTH_CODES.ADD_WHOLE_BURLER,
      AUTH_CODES.ADD_JOINT_BURLER,
      AUTH_CODES.ADD_FOCUS_BURLER,
    ]);
    return this.propertyService.listButlerRecords(tenant, 'ROOM', { roomId });
  }

  @Get('butlers/room')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  listRoomButlers(
    @CurrentTenant() tenant: TenantContext,
    @Query('roomId', new ParseOptionalUuidPipe('roomId')) roomId?: string,
    @Query('businessType') businessType?: string,
  ) {
    assertHasAnyPermission(tenant, [
      AUTH_CODES.ADD_WHOLE_BURLER,
      AUTH_CODES.ADD_JOINT_BURLER,
      AUTH_CODES.ADD_FOCUS_BURLER,
    ]);
    return this.propertyService.listRoomButlers(tenant, { roomId, businessType });
  }

  @Get('butlers/room/:roomId')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  listRoomButlersByPath(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
  ) {
    assertHasAnyPermission(tenant, [
      AUTH_CODES.ADD_WHOLE_BURLER,
      AUTH_CODES.ADD_JOINT_BURLER,
      AUTH_CODES.ADD_FOCUS_BURLER,
    ]);
    return this.propertyService.listRoomButlers(tenant, { roomId });
  }

  @Get('butlers/housing/:housingId')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  listHousingButlersByPath(
    @CurrentTenant() tenant: TenantContext,
    @Param('housingId', ParseUUIDPipe) housingId: string,
  ) {
    assertHasAnyPermission(tenant, [
      AUTH_CODES.ADD_WHOLE_BURLER,
      AUTH_CODES.ADD_JOINT_BURLER,
      AUTH_CODES.ADD_FOCUS_BURLER,
    ]);
    return this.propertyService.listHousingButlers(tenant, { housingId });
  }

  @Get('butlers')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  listHousingButlers(
    @CurrentTenant() tenant: TenantContext,
    @Query('housingId', new ParseOptionalUuidPipe('housingId')) housingId?: string,
    @Query('businessType') businessType?: string,
  ) {
    assertHasAnyPermission(tenant, [
      AUTH_CODES.ADD_WHOLE_BURLER,
      AUTH_CODES.ADD_JOINT_BURLER,
      AUTH_CODES.ADD_FOCUS_BURLER,
    ]);
    return this.propertyService.listHousingButlers(tenant, { housingId, businessType });
  }

  @Post('butlers/room')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  assignRoomButler(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(AssignButlerBodySchema))
    body: ReturnType<typeof AssignButlerBodySchema.parse>,
  ) {
    assertHasAnyPermission(tenant, [
      AUTH_CODES.ADD_WHOLE_BURLER,
      AUTH_CODES.ADD_JOINT_BURLER,
      AUTH_CODES.ADD_FOCUS_BURLER,
    ]);
    return this.propertyService.assignButler(tenant, { ...body, targetScope: 'ROOM' });
  }

  @Post('butlers')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  assignHousingButler(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(AssignButlerBodySchema))
    body: ReturnType<typeof AssignButlerBodySchema.parse>,
  ) {
    assertHasAnyPermission(tenant, [
      AUTH_CODES.ADD_WHOLE_BURLER,
      AUTH_CODES.ADD_JOINT_BURLER,
      AUTH_CODES.ADD_FOCUS_BURLER,
    ]);
    return this.propertyService.assignButler(tenant, {
      ...body,
      targetScope: body.targetScope ?? 'HOUSING',
    });
  }

  @Delete('butlers/room/:id')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  clearRoomButler(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    assertHasAnyPermission(tenant, [
      AUTH_CODES.ADD_WHOLE_BURLER,
      AUTH_CODES.ADD_JOINT_BURLER,
      AUTH_CODES.ADD_FOCUS_BURLER,
    ]);
    return this.propertyService.clearButler(tenant, 'ROOM', id);
  }

  @Delete('butlers/:id')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  clearHousingButler(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    assertHasAnyPermission(tenant, [
      AUTH_CODES.ADD_WHOLE_BURLER,
      AUTH_CODES.ADD_JOINT_BURLER,
      AUTH_CODES.ADD_FOCUS_BURLER,
    ]);
    return this.propertyService.clearButler(tenant, 'HOUSING', id);
  }

  @Get('housings')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  async listHousings(
    @CurrentTenant() tenant: TenantContext,
    @Query('businessType') businessType?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('page') pageStr?: string,
    @Query('pageSize') pageSizeStr?: string,
  ) {
    const page = Math.max(1, Number(pageStr || 1));
    const pageSize = Math.min(100, Math.max(1, Number(pageSizeStr || 20)));
    const { items, total } = await this.propertyService.listHousings(tenant, { businessType, storeId }, page, pageSize);
    return paginated(items, page, pageSize, total);
  }

  // ---- Static /housings/* routes MUST precede :housingId ----
  @Get('housings/next-house-code')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  getNextHouseCode(
    @CurrentTenant() tenant: TenantContext,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('businessType') businessType?: string,
  ) {
    const parsedBiz = businessType ? BusinessTypeSchema.parse(businessType) : undefined;
    return this.propertyService.getNextHouseCode(tenant, storeId, parsedBiz);
  }

  @Get('housings/next-code')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  getNextCodeAlias(
    @CurrentTenant() tenant: TenantContext,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('businessType') businessType?: string,
  ) {
    const parsedBiz = businessType ? BusinessTypeSchema.parse(businessType) : undefined;
    return this.propertyService.getNextHouseCode(tenant, storeId, parsedBiz);
  }

  @Get('housings/check-overlap')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  checkLandlordOverlap(
    @CurrentTenant() tenant: TenantContext,
    @Query('housingId', new ParseOptionalUuidPipe('housingId')) housingId?: string,
    @Query('communityId', new ParseOptionalUuidPipe('communityId')) communityId?: string,
    @Query('building') building?: string,
    @Query('unitName') unitName?: string,
    @Query('doorNumber') doorNumber?: string,
    @Query('hostingStartTime') hostingStartTime?: string,
    @Query('hostingEndTime') hostingEndTime?: string,
    @Query('leaseStartTime') leaseStartTime?: string,
    @Query('leaseEndTime') leaseEndTime?: string,
    @Query('excludeHousingId', new ParseOptionalUuidPipe('excludeHousingId')) excludeHousingId?: string,
  ) {
    return this.propertyService.checkLandlordOverlap(tenant, {
      housingId,
      communityId,
      building,
      unitName,
      doorNumber,
      hostingStartTime,
      hostingEndTime,
      leaseStartTime,
      leaseEndTime,
      excludeHousingId,
    });
  }

  @Get('housings/salesman-preview')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  previewSalesmanBatch(
    @CurrentTenant() tenant: TenantContext,
    @Query('businessType') businessType?: string,
    @Query('oldSalesmanMemberId', new ParseOptionalUuidPipe('oldSalesmanMemberId')) oldSalesmanMemberId?: string,
    @Query('housingId', new ParseOptionalUuidPipe('housingId')) housingId?: string,
    @Query('roomId', new ParseOptionalUuidPipe('roomId')) roomId?: string,
    @Query('transferSide') transferSide?: 'LANDLORD' | 'ROOM' | 'BOTH',
  ) {
    assertHasAnyPermission(tenant, [
      AUTH_CODES.WHOLE_EDIT_HOUSING_SALEMAN,
      AUTH_CODES.JOINT_EDIT_HOUSING_SALEMAN,
      AUTH_CODES.FOCUS_EDIT_HOUSING_SALEMAN,
    ]);
    return this.propertyService.previewSalesmanBatch(tenant, {
      businessType,
      oldSalesmanMemberId,
      housingId,
      roomId,
      transferSide,
    });
  }

  @Post('housings/register-check')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  registerLandlordCheck(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(FlexibleBodySchema)) body: Record<string, unknown>,
  ) {
    return this.propertyService.registerLandlordCheck(tenant, body);
  }

  @Post('housings/preview-bills')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  previewLandlordBills(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(FlexibleBodySchema)) body: Record<string, unknown>,
  ) {
    return this.propertyService.previewLandlordExpendBills(tenant, body);
  }

  @Post('housings/expend-bill-preview')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  previewLandlordExpendBillsAlias(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(FlexibleBodySchema)) body: Record<string, unknown>,
  ) {
    return this.propertyService.previewLandlordExpendBills(tenant, body);
  }

  @Post('housings/register')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  registerHousingLandlord(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(FlexibleBodySchema)) body: Record<string, unknown>,
  ) {
    return this.propertyService.createHousingWithRooms(tenant, body);
  }

  @Post('housings/register-project')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE, AUTH_CODES.FOCUS_ADD_HOUSING)
  registerCentralizedProjectOnly(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(FlexibleBodySchema)) body: Record<string, unknown>,
  ) {
    return this.propertyService.registerCentralizedProjectOnly(tenant, body);
  }

  @Post('housings/:housingId/complete-centralized-registration/preview')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE, AUTH_CODES.FOCUS_ADD_HOUSING)
  previewCompleteCentralizedRegistration(
    @CurrentTenant() tenant: TenantContext,
    @Param('housingId', ParseUUIDPipe) housingId: string,
    @Body(new ZodValidationPipe(FlexibleBodySchema)) body: Record<string, unknown>,
  ) {
    return this.propertyService.previewCompleteCentralizedRegistration(tenant, housingId, body);
  }

  @Post('housings/:housingId/complete-centralized-registration')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE, AUTH_CODES.FOCUS_ADD_HOUSING)
  completeCentralizedProjectRegistration(
    @CurrentTenant() tenant: TenantContext,
    @Param('housingId', ParseUUIDPipe) housingId: string,
    @Body(new ZodValidationPipe(FlexibleBodySchema)) body: Record<string, unknown>,
  ) {
    return this.propertyService.completeCentralizedProjectRegistration(tenant, housingId, body);
  }

  @Post('housings')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  createHousing(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(FlexibleBodySchema)) body: Record<string, unknown>,
  ) {
    return this.propertyService.createHousingWithRooms(tenant, body);
  }

  @Post('housings/batch-salesman')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  batchTransferSalesman(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(BatchSalesmanBodySchema))
    body: ReturnType<typeof BatchSalesmanBodySchema.parse>,
  ) {
    assertHasAnyPermission(tenant, [
      AUTH_CODES.WHOLE_EDIT_HOUSING_SALEMAN,
      AUTH_CODES.JOINT_EDIT_HOUSING_SALEMAN,
      AUTH_CODES.FOCUS_EDIT_HOUSING_SALEMAN,
    ]);
    const transferSide: 'LANDLORD' | 'ROOM' | 'BOTH' =
      body.transferSide ??
      (body.type === 1 || body.type === 'LANDLORD'
        ? 'LANDLORD'
        : body.type === 2 || body.type === 'ROOM'
          ? 'ROOM'
          : 'BOTH');
    return this.propertyService.batchTransferSalesman(tenant, {
      businessType: body.businessType,
      transferSide,
      oldSalesmanMemberId: body.oldSalesmanMemberId,
      newSalesmanMemberId: body.newSalesmanMemberId,
      housingIds: body.housingIds,
      roomIds: body.roomIds,
    });
  }

  @Post('housings/transfer-store/preview')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_TRANSFER_STORE)
  previewTransferStore(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(TransferStorePreviewBodySchema))
    body: ReturnType<typeof TransferStorePreviewBodySchema.parse>,
  ) {
    return this.propertyService.previewTransferStore(tenant, body);
  }

  @Post('housings/transfer-store')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_TRANSFER_STORE)
  transferStore(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(TransferStorePreviewBodySchema))
    body: ReturnType<typeof TransferStorePreviewBodySchema.parse>,
  ) {
    return this.propertyService.transferStore(tenant, body);
  }

  @Get('housings/:housingId')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  getHousingDetail(@CurrentTenant() tenant: TenantContext, @Param('housingId', ParseUUIDPipe) housingId: string) {
    return this.propertyService.getHousingDetail(tenant, housingId);
  }

  @Get('housings/:housingId/landlord-detail')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  getLandlordDetail(@CurrentTenant() tenant: TenantContext, @Param('housingId', ParseUUIDPipe) housingId: string) {
    return this.propertyService.getLandlordDetail(tenant, housingId);
  }

  @Get('housings/:housingId/classic-bundle')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  getHousingClassicBundle(@CurrentTenant() tenant: TenantContext, @Param('housingId', ParseUUIDPipe) housingId: string) {
    return this.propertyService.getHousingClassicBundle(tenant, housingId);
  }

  @Patch('housings/:housingId')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  updateHousing(
    @CurrentTenant() tenant: TenantContext,
    @Param('housingId', ParseUUIDPipe) housingId: string,
    @Body(new ZodValidationPipe(FlexibleBodySchema)) body: Record<string, unknown>,
  ) {
    return this.propertyService.updateHousing(tenant, housingId, body);
  }

  @Put('housings/:housingId/landlord')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  updateHousingLandlord(
    @CurrentTenant() tenant: TenantContext,
    @Param('housingId', ParseUUIDPipe) housingId: string,
    @Body(new ZodValidationPipe(FlexibleBodySchema)) body: Record<string, unknown>,
  ) {
    return this.propertyService.updateHousing(tenant, housingId, body);
  }

  @Patch('housings/:housingId/staff')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  assignHousingStaff(
    @CurrentTenant() tenant: TenantContext,
    @Param('housingId', ParseUUIDPipe) housingId: string,
    @Body(new ZodValidationPipe(AssignStaffBodySchema))
    body: ReturnType<typeof AssignStaffBodySchema.parse>,
  ) {
    assertHasAnyPermission(tenant, [
      AUTH_CODES.WHOLE_EDIT_HOUSING_SALEMAN,
      AUTH_CODES.JOINT_EDIT_HOUSING_SALEMAN,
      AUTH_CODES.FOCUS_EDIT_HOUSING_SALEMAN,
    ]);
    return this.propertyService.assignHousingStaff(tenant, housingId, body);
  }

  @Get('rooms/export')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  async exportRooms(
    @CurrentTenant() tenant: TenantContext,
    @Res() reply: FastifyReply,
    @Query('businessType') businessType?: string,
    @Query('leaseState') leaseState?: string,
    @Query('subState') subState?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('keyword') keyword?: string,
    @Query('minPrice') minPrice?: string,
    @Query('maxPrice') maxPrice?: string,
    @Query('minVacantDays') minVacantDays?: string,
    @Query('maxVacantDays') maxVacantDays?: string,
    @Query('vacantDaysRange') vacantDaysRange?: string,
    @Query('onlyDirty') onlyDirty?: string,
    @Query('onlyFrozen') onlyFrozen?: string,
    @Query('onlyWegArrears') onlyWegArrears?: string,
    @Query('orientation') orientation?: string,
    @Query('minFloor') minFloor?: string,
    @Query('maxFloor') maxFloor?: string,
    @Query('minArea') minArea?: string,
    @Query('maxArea') maxArea?: string,
    @Query('hasPrivateBath') hasPrivateBath?: string,
    @Query('hasBalcony') hasBalcony?: string,
    @Query('hasAirConditioner') hasAirConditioner?: string,
    @Query('hasSmartLock') hasSmartLock?: string,
    @Query('hasSmartMeter') hasSmartMeter?: string,
    @Query('burnHouseOnly') burnHouseOnly?: string,
    @Query('searchField') searchField?: string,
    @Query('searchValue') searchValue?: string,
    @Query('staffRole') staffRole?: string,
    @Query('staffMemberId', new ParseOptionalUuidPipe('staffMemberId')) staffMemberId?: string,
    @Query('decorationState') decorationState?: string,
    @Query('roomTypeName') roomTypeName?: string,
    @Query('areaName') areaName?: string,
    @Query('minRentPrice') minRentPrice?: string,
    @Query('maxRentPrice') maxRentPrice?: string,
    @Query('verifyStatus') verifyStatus?: string,
  ) {
    const buffer = await this.propertyService.exportRoomsXlsx(tenant, {
      businessType,
      leaseState,
      subState,
      storeId,
      keyword,
      minPrice,
      maxPrice,
      minVacantDays,
      maxVacantDays,
      vacantDaysRange,
      onlyDirty,
      onlyFrozen,
      onlyWegArrears,
      orientation,
      minFloor,
      maxFloor,
      minArea,
      maxArea,
      hasPrivateBath,
      hasBalcony,
      hasAirConditioner,
      hasSmartLock,
      hasSmartMeter,
      burnHouseOnly,
      searchField,
      searchValue,
      staffRole,
      staffMemberId,
      decorationState,
      roomTypeName,
      areaName,
      minRentPrice,
      maxRentPrice,
      verifyStatus,
    });
    sendExcelReply(reply, `房源房间台账_${new Date().toISOString().slice(0, 10)}.xlsx`, buffer);
  }

  @Post('rooms/import')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  importRooms(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(ImportRoomsExcelSchema))
    body: ReturnType<typeof ImportRoomsExcelSchema.parse>,
  ) {
    return this.propertyService.importRoomsFromExcel(tenant, body.dataBase64);
  }

  @Get('rooms')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  async listRooms(
    @CurrentTenant() tenant: TenantContext,
    @Query('businessType') businessType?: string,
    @Query('leaseState') leaseState?: string,
    @Query('subState') subState?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('keyword') keyword?: string,
    @Query('minPrice') minPrice?: string,
    @Query('maxPrice') maxPrice?: string,
    @Query('minVacantDays') minVacantDays?: string,
    @Query('maxVacantDays') maxVacantDays?: string,
    @Query('vacantDaysRange') vacantDaysRange?: string,
    @Query('onlyDirty') onlyDirty?: string,
    @Query('onlyFrozen') onlyFrozen?: string,
    @Query('onlyWegArrears') onlyWegArrears?: string,
    @Query('orientation') orientation?: string,
    @Query('minFloor') minFloor?: string,
    @Query('maxFloor') maxFloor?: string,
    @Query('minArea') minArea?: string,
    @Query('maxArea') maxArea?: string,
    @Query('minFloorPrice') minFloorPrice?: string,
    @Query('maxFloorPrice') maxFloorPrice?: string,
    @Query('hasPrivateBath') hasPrivateBath?: string,
    @Query('hasBalcony') hasBalcony?: string,
    @Query('hasAirConditioner') hasAirConditioner?: string,
    @Query('hasSmartLock') hasSmartLock?: string,
    @Query('hasSmartMeter') hasSmartMeter?: string,
    @Query('salesmanMemberId', new ParseOptionalUuidPipe('salesmanMemberId')) salesmanMemberId?: string,
    @Query('butlerMemberId', new ParseOptionalUuidPipe('butlerMemberId')) butlerMemberId?: string,
    @Query('houseTag') houseTag?: string,
    @Query('burnHouseOnly') burnHouseOnly?: string,
    @Query('onlyConfiguring') onlyConfiguring?: string,
    @Query('onlyExpired') onlyExpired?: string,
    @Query('searchField') searchField?: string,
    @Query('searchValue') searchValue?: string,
    @Query('staffRole') staffRole?: string,
    @Query('staffMemberId', new ParseOptionalUuidPipe('staffMemberId')) staffMemberId?: string,
    @Query('decorationState') decorationState?: string,
    @Query('roomTypeName') roomTypeName?: string,
    @Query('areaName') areaName?: string,
    @Query('minRentPrice') minRentPrice?: string,
    @Query('maxRentPrice') maxRentPrice?: string,
    @Query('verifyStatus') verifyStatus?: string,
    @Query('page') pageStr?: string,
    @Query('pageSize') pageSizeStr?: string,
  ) {
    const page = normalizeRoomListPage(pageStr);
    const pageSize = normalizeRoomListPageSize(pageSizeStr);
    const { items, total } = await this.propertyService.listRooms(
      tenant,
      roomListFiltersFromQuery({
        businessType,
        leaseState,
        subState,
        storeId,
        keyword,
        minPrice,
        maxPrice,
        minVacantDays,
        maxVacantDays,
        vacantDaysRange,
        onlyDirty,
        onlyFrozen,
        onlyWegArrears,
        orientation,
        minFloor,
        maxFloor,
        minArea,
        maxArea,
        minFloorPrice,
        maxFloorPrice,
        hasPrivateBath,
        hasBalcony,
        hasAirConditioner,
        hasSmartLock,
        hasSmartMeter,
        salesmanMemberId,
        butlerMemberId,
        houseTag,
        burnHouseOnly,
        onlyConfiguring,
        onlyExpired,
        searchField,
        searchValue,
        staffRole,
        staffMemberId,
        decorationState,
        roomTypeName,
        areaName,
        minRentPrice,
        maxRentPrice,
        verifyStatus,
      }),
      page,
      pageSize,
    );
    return paginated(items, page, pageSize, total);
  }

  @Post('rooms')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  createRoom(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(DualRoomCreateSchema)) body: ReturnType<typeof DualRoomCreateSchema.parse>,
  ) {
    return this.propertyService.createRoom(tenant, body);
  }

  /**
   * 底栏聚合。**必须**接收与 `GET /rooms` 同一组筛选参数：
   * 底栏「合计 N 间」与列表条数并排显示，只带 businessType + storeId
   * 会让两处数字在搜索 / 更多筛选后不一致（R-41 / R-44）。
   */
  @Get('rooms/statistics')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  getRoomStatistics(
    @CurrentTenant() tenant: TenantContext,
    @Query('businessType') businessType?: string,
    @Query('leaseState') leaseState?: string,
    @Query('subState') subState?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('keyword') keyword?: string,
    @Query('minPrice') minPrice?: string,
    @Query('maxPrice') maxPrice?: string,
    @Query('minVacantDays') minVacantDays?: string,
    @Query('maxVacantDays') maxVacantDays?: string,
    @Query('vacantDaysRange') vacantDaysRange?: string,
    @Query('onlyDirty') onlyDirty?: string,
    @Query('onlyFrozen') onlyFrozen?: string,
    @Query('onlyWegArrears') onlyWegArrears?: string,
    @Query('orientation') orientation?: string,
    @Query('minFloor') minFloor?: string,
    @Query('maxFloor') maxFloor?: string,
    @Query('minArea') minArea?: string,
    @Query('maxArea') maxArea?: string,
    @Query('minFloorPrice') minFloorPrice?: string,
    @Query('maxFloorPrice') maxFloorPrice?: string,
    @Query('hasPrivateBath') hasPrivateBath?: string,
    @Query('hasBalcony') hasBalcony?: string,
    @Query('hasAirConditioner') hasAirConditioner?: string,
    @Query('hasSmartLock') hasSmartLock?: string,
    @Query('hasSmartMeter') hasSmartMeter?: string,
    @Query('salesmanMemberId', new ParseOptionalUuidPipe('salesmanMemberId')) salesmanMemberId?: string,
    @Query('butlerMemberId', new ParseOptionalUuidPipe('butlerMemberId')) butlerMemberId?: string,
    @Query('houseTag') houseTag?: string,
    @Query('burnHouseOnly') burnHouseOnly?: string,
    @Query('onlyConfiguring') onlyConfiguring?: string,
    @Query('onlyExpired') onlyExpired?: string,
    @Query('searchField') searchField?: string,
    @Query('searchValue') searchValue?: string,
    @Query('staffRole') staffRole?: string,
    @Query('staffMemberId', new ParseOptionalUuidPipe('staffMemberId')) staffMemberId?: string,
    @Query('decorationState') decorationState?: string,
    @Query('roomTypeName') roomTypeName?: string,
    @Query('areaName') areaName?: string,
    @Query('minRentPrice') minRentPrice?: string,
    @Query('maxRentPrice') maxRentPrice?: string,
    @Query('verifyStatus') verifyStatus?: string,
  ) {
    return this.propertyService.getRoomStatistics(
      tenant,
      roomListFiltersFromQuery({
        businessType,
        leaseState,
        subState,
        storeId,
        keyword,
        minPrice,
        maxPrice,
        minVacantDays,
        maxVacantDays,
        vacantDaysRange,
        onlyDirty,
        onlyFrozen,
        onlyWegArrears,
        orientation,
        minFloor,
        maxFloor,
        minArea,
        maxArea,
        minFloorPrice,
        maxFloorPrice,
        hasPrivateBath,
        hasBalcony,
        hasAirConditioner,
        hasSmartLock,
        hasSmartMeter,
        salesmanMemberId,
        butlerMemberId,
        houseTag,
        burnHouseOnly,
        onlyConfiguring,
        onlyExpired,
        searchField,
        searchValue,
        staffRole,
        staffMemberId,
        decorationState,
        roomTypeName,
        areaName,
        minRentPrice,
        maxRentPrice,
        verifyStatus,
      }),
    );
  }

  @Post('rooms/batch-pricing')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  batchUpdateRoomPricing(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(BatchRoomPricingRequestSchema))
    body: ReturnType<typeof BatchRoomPricingRequestSchema.parse>,
  ) {
    return this.propertyService.batchUpdateRoomPricing(tenant, body);
  }

  @Get('rooms/:roomId')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  getRoomDetail(@CurrentTenant() tenant: TenantContext, @Param('roomId', ParseUUIDPipe) roomId: string) {
    return this.propertyService.getRoomDetail(tenant, roomId);
  }

  @Get('rooms/:roomId/sign-precheck')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  getRoomSignPrecheck(@CurrentTenant() tenant: TenantContext, @Param('roomId', ParseUUIDPipe) roomId: string) {
    return this.propertyService.getRoomSignPrecheck(tenant, roomId);
  }

  @Patch('rooms/:roomId/staff')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  assignRoomStaff(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Body(new ZodValidationPipe(AssignStaffBodySchema))
    body: ReturnType<typeof AssignStaffBodySchema.parse>,
  ) {
    assertHasAnyPermission(tenant, [
      AUTH_CODES.WHOLE_EDIT_HOUSING_SALEMAN,
      AUTH_CODES.JOINT_EDIT_HOUSING_SALEMAN,
      AUTH_CODES.FOCUS_EDIT_HOUSING_SALEMAN,
    ]);
    return this.propertyService.assignRoomStaff(tenant, roomId, body);
  }

  @Get('rooms/:roomId/profile')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  getRoomProfile(@CurrentTenant() tenant: TenantContext, @Param('roomId', ParseUUIDPipe) roomId: string) {
    return this.propertyService.getRoomProfile(tenant, roomId);
  }

  @Get('qft-replica/rooms/:roomId/detail-modal')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  getQftRoomDetailModal(@CurrentTenant() tenant: TenantContext, @Param('roomId', ParseUUIDPipe) roomId: string) {
    return this.propertyService.getQftRoomDetailModal(tenant, roomId);
  }

  @Post('rooms/:roomId/media')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  uploadRoomMedia(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Body(new ZodValidationPipe(UploadRoomMediaRequestSchema))
    body: ReturnType<typeof UploadRoomMediaRequestSchema.parse>,
  ) {
    return this.roomMediaService.uploadRoomMedia(tenant, roomId, body);
  }

  @Patch('rooms/:roomId/media/reorder')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  reorderRoomMedia(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Body(new ZodValidationPipe(ReorderRoomMediaRequestSchema))
    body: ReturnType<typeof ReorderRoomMediaRequestSchema.parse>,
  ) {
    return this.roomMediaService.reorderRoomMedia(tenant, roomId, body);
  }

  @Post('rooms/:roomId/media/qr-token')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  createRoomQrUploadToken(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Body(new ZodValidationPipe(CreateRoomQrUploadTokenRequestSchema))
    body: ReturnType<typeof CreateRoomQrUploadTokenRequestSchema.parse>,
  ) {
    return this.roomMediaService.createQrUploadToken(tenant, roomId, body);
  }

  @Get('rooms/:roomId/attachments')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  listRoomAttachments(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Query('spaceTag') spaceTag?: string,
  ) {
    return this.roomMediaService.listRoomAttachments(tenant, roomId, spaceTag);
  }

  @Patch('rooms/:roomId/media/:mediaId')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  updateRoomMedia(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Param('mediaId', ParseUUIDPipe) mediaId: string,
    @Body(new ZodValidationPipe(UpdateRoomMediaRequestSchema))
    body: ReturnType<typeof UpdateRoomMediaRequestSchema.parse>,
  ) {
    return this.roomMediaService.updateRoomMedia(tenant, roomId, mediaId, body);
  }

  @Delete('rooms/:roomId/media/:mediaId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  async deleteRoomMedia(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Param('mediaId', ParseUUIDPipe) mediaId: string,
  ) {
    await this.roomMediaService.deleteRoomMedia(tenant, roomId, mediaId);
  }

  @AllowMediaAccessQuery()
  @Get('media/files/:companyId/:fileToken')
  async serveMediaFile(
    @Req() req: { headers: { authorization?: string }; id?: string },
    @Param('companyId') companyId: string,
    @Param('fileToken') fileToken: string,
    @Query('mediaAccess') mediaAccess: string | undefined,
    @Res() reply: FastifyReply,
  ) {
    const requestId = req.id || 'req-media';
    let file: { buffer: Buffer; mimeType: string; fileName: string };
    const bearer = req.headers.authorization;
    if (bearer?.startsWith('Bearer ')) {
      const tenant = await resolveTenantFromBearer(
        this.tenantPrisma,
        bearer,
        requestId,
      );
      if (!tenant) {
        throw new DomainHttpException(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED, 'Unauthenticated request');
      }
      file = await this.roomMediaService.readAuthorizedMediaFile(tenant, companyId, fileToken);
    } else if (mediaAccess) {
      file = await this.roomMediaService.readMediaFileWithAccessToken(companyId, fileToken, mediaAccess);
    } else {
      throw new DomainHttpException(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED, 'Unauthenticated request');
    }
    reply
      .header('Content-Type', file.mimeType)
      .header('Cache-Control', 'private, max-age=60')
      .header('Content-Disposition', `inline; filename="${encodeURIComponent(file.fileName)}"`)
      .send(file.buffer);
  }

  @Public()
  @Get('media/qr-session/:token')
  getQrUploadSession(@Param('token') token: string) {
    return this.roomMediaService.getQrUploadSession(token);
  }

  @Public()
  @Post('media/qr-upload/:token')
  uploadViaQrToken(
    @Param('token') token: string,
    @Body(new ZodValidationPipe(UploadRoomMediaRequestSchema))
    body: ReturnType<typeof UploadRoomMediaRequestSchema.parse>,
  ) {
    return this.roomMediaService.uploadViaQrToken(token, body);
  }

  @Post('rooms/:roomId/follow-ups')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  createRoomFollowUp(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Body(new ZodValidationPipe(CreateRoomFollowUpRequestSchema))
    body: ReturnType<typeof CreateRoomFollowUpRequestSchema.parse>,
  ) {
    return this.propertyService.createRoomFollowUp(tenant, roomId, body);
  }

  @Delete('rooms/:roomId/follow-ups/:followUpId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  async deleteRoomFollowUp(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Param('followUpId', ParseUUIDPipe) followUpId: string,
  ) {
    await this.propertyService.deleteRoomFollowUp(tenant, roomId, followUpId);
  }

  @Post('rooms/:roomId/memos')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  createRoomMemo(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Body(new ZodValidationPipe(CreateRoomMemoRequestSchema))
    body: ReturnType<typeof CreateRoomMemoRequestSchema.parse>,
  ) {
    return this.propertyService.createRoomMemo(tenant, roomId, body);
  }

  @Patch('rooms/:roomId/memos/:memoId')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  updateRoomMemo(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Param('memoId', ParseUUIDPipe) memoId: string,
    @Body(new ZodValidationPipe(UpdateRoomMemoRequestSchema))
    body: ReturnType<typeof UpdateRoomMemoRequestSchema.parse>,
  ) {
    return this.propertyService.updateRoomMemo(tenant, roomId, memoId, body);
  }

  @Delete('rooms/:roomId/memos/:memoId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  async deleteRoomMemo(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Param('memoId', ParseUUIDPipe) memoId: string,
  ) {
    await this.propertyService.deleteRoomMemo(tenant, roomId, memoId);
  }

  @Patch('rooms/:roomId')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  updateRoom(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Body(new ZodValidationPipe(UpdateRoomRequestSchema)) body: ReturnType<typeof UpdateRoomRequestSchema.parse>,
  ) {
    return this.propertyService.updateRoom(tenant, roomId, body);
  }

  @Post('rooms/:roomId/operational-flags')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_ROOM_STATE_CHANGE)
  updateOperationalFlags(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Body(new ZodValidationPipe(UpdateOperationalFlagsRequestSchema))
    body: ReturnType<typeof UpdateOperationalFlagsRequestSchema.parse>,
  ) {
    return this.propertyService.updateOperationalFlags(tenant, roomId, body);
  }

  @Post('rooms/:roomId/register-deposit')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_ROOM_REGISTER_DEPOSIT)
  registerDeposit(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Body(new ZodValidationPipe(DualDepositRegisterSchema))
    body: ReturnType<typeof DualDepositRegisterSchema.parse>,
  ) {
    return this.propertyService.registerDeposit(tenant, roomId, body);
  }

  @Post('rooms/:roomId/deposit-records')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission(AUTH_CODES.LEASE_ROOM_REGISTER_DEPOSIT)
  createRoomDepositRecord(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Body(new ZodValidationPipe(CreateRoomDepositRecordRequestSchema))
    body: ReturnType<typeof CreateRoomDepositRecordRequestSchema.parse>,
  ) {
    return this.propertyService.createRoomDepositRecord(tenant, roomId, body);
  }

  @Post('rooms/:roomId/quick-accounting')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission(AUTH_CODES.FINANCE_BILL_CREATE)
  createRoomQuickAccounting(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Body(new ZodValidationPipe(CreateRoomQuickAccountingRequestSchema))
    body: ReturnType<typeof CreateRoomQuickAccountingRequestSchema.parse>,
  ) {
    return this.propertyService.createRoomQuickAccounting(tenant, roomId, body);
  }

  @Post('rooms/:roomId/deposit')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_ROOM_REGISTER_DEPOSIT)
  registerDepositAlias(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Body(new ZodValidationPipe(DualDepositRegisterSchema))
    body: ReturnType<typeof DualDepositRegisterSchema.parse>,
  ) {
    return this.propertyService.registerDeposit(tenant, roomId, body);
  }

  @Post('rooms/:roomId/refund-deposit')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_ROOM_REGISTER_DEPOSIT)
  refundDeposit(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Body(new ZodValidationPipe(RefundDepositRequestSchema))
    body: ReturnType<typeof RefundDepositRequestSchema.parse>,
  ) {
    return this.propertyService.refundDeposit(tenant, roomId, body);
  }

  @Post('rooms/:roomId/submit-delivery-approval')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  submitDeliveryApproval(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Body(new ZodValidationPipe(SubmitDeliveryApprovalRequestSchema))
    body?: ReturnType<typeof SubmitDeliveryApprovalRequestSchema.parse>,
  ) {
    return this.propertyService.submitDeliveryApproval(tenant, roomId, body?.items ? body : undefined);
  }

  @Post('rooms/:roomId/coupons')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.FINANCE_BILL_CREATE)
  grantCoupon(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Body(new ZodValidationPipe(GrantCouponRequestSchema))
    body: ReturnType<typeof GrantCouponRequestSchema.parse>,
  ) {
    return this.propertyService.grantCoupon(tenant, roomId, body);
  }

  @Get('rooms/:roomId/delivery-assets')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  getDeliveryAssets(@CurrentTenant() tenant: TenantContext, @Param('roomId', ParseUUIDPipe) roomId: string) {
    return this.propertyService.getDeliveryAssets(tenant, roomId);
  }

  @Put('rooms/:roomId/delivery-assets')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  upsertDeliveryAssets(
    @CurrentTenant() tenant: TenantContext,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Body(new ZodValidationPipe(UpsertDeliveryAssetsRequestSchema))
    body: ReturnType<typeof UpsertDeliveryAssetsRequestSchema.parse>,
  ) {
    return this.propertyService.upsertDeliveryAssets(tenant, roomId, body);
  }

  @Post('rooms/:roomId/soft-delete')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  softDeleteRoom(@CurrentTenant() tenant: TenantContext, @Param('roomId', ParseUUIDPipe) roomId: string) {
    return this.propertyService.softDeleteRoom(tenant, roomId);
  }

  @Post('housings/:housingId/soft-delete')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  softDeleteHousing(@CurrentTenant() tenant: TenantContext, @Param('housingId', ParseUUIDPipe) housingId: string) {
    return this.propertyService.softDeleteHousing(tenant, housingId);
  }

  @Get('recycle-bin/housings')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  listRecycleBinHousings(@CurrentTenant() tenant: TenantContext) {
    return this.propertyService.listRecycleBinHousings(tenant);
  }

  @Post('recycle-bin/housings/:housingId/restore')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  restoreHousing(@CurrentTenant() tenant: TenantContext, @Param('housingId', ParseUUIDPipe) housingId: string) {
    return this.propertyService.restoreHousingFromRecycleBin(tenant, housingId);
  }

  @Delete('recycle-bin/housings/:housingId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  async purgeHousing(@CurrentTenant() tenant: TenantContext, @Param('housingId', ParseUUIDPipe) housingId: string) {
    await this.propertyService.purgeHousingFromRecycleBin(tenant, housingId);
  }

  @Get('recycle-bin/rooms')
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_VIEW)
  listRecycleBinRooms(@CurrentTenant() tenant: TenantContext) {
    return this.propertyService.listRecycleBinRooms(tenant);
  }

  @Post('recycle-bin/rooms/:roomId/restore')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  restoreRoom(@CurrentTenant() tenant: TenantContext, @Param('roomId', ParseUUIDPipe) roomId: string) {
    return this.propertyService.restoreRoomFromRecycleBin(tenant, roomId);
  }

  @Delete('recycle-bin/rooms/:roomId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(AUTH_CODES.LEASE_HOUSING_WRITE)
  async purgeRoom(@CurrentTenant() tenant: TenantContext, @Param('roomId', ParseUUIDPipe) roomId: string) {
    await this.propertyService.purgeRoomFromRecycleBin(tenant, roomId);
  }

  @Get('rules/effective')
  @RequirePermission(AUTH_CODES.SYSTEM_RULES_MANAGE)
  resolveEffectiveRules(
    @CurrentTenant() tenant: TenantContext,
    @Query('ruleDomain') ruleDomain: string,
    @Query('businessType') businessType?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('communityId', new ParseOptionalUuidPipe('communityId')) communityId?: string,
    @Query('roomId', new ParseOptionalUuidPipe('roomId')) roomId?: string,
  ) {
    return this.propertyService.resolveEffectiveRulesForScope(tenant, {
      ruleDomain: ruleDomain || 'RENTAL_DEFAULT',
      businessType,
      storeId,
      communityId,
      roomId,
    });
  }

  @Put('rules/:scopeType/:scopeId')
  @RequirePermission(AUTH_CODES.SYSTEM_RULES_MANAGE)
  upsertRule(
    @CurrentTenant() tenant: TenantContext,
    @Param('scopeType', new ZodValidationPipe(ConfigScopeTypeSchema))
    scopeType: ReturnType<typeof ConfigScopeTypeSchema.parse>,
    @Param('scopeId', ParseUUIDPipe) scopeId: string,
    @Body(new ZodValidationPipe(UpsertRuleBodySchema)) body: ReturnType<typeof UpsertRuleBodySchema.parse>,
  ) {
    return this.propertyService.upsertScopedRule(tenant, scopeType, scopeId, body);
  }

  @Get('views/:viewCode')
  listViews(@CurrentTenant() tenant: TenantContext, @Param('viewCode') viewCode: string) {
    return this.propertyService.listViews(tenant, viewCode);
  }

  @Post('views/:viewCode')
  createView(
    @CurrentTenant() tenant: TenantContext,
    @Param('viewCode') viewCode: string,
    @Body(new ZodValidationPipe(UpsertViewPreferenceRequestSchema))
    body: ReturnType<typeof UpsertViewPreferenceRequestSchema.parse>,
  ) {
    return this.propertyService.createView(tenant, viewCode, body);
  }

  @Put('views/:viewCode/:viewId')
  updateView(
    @CurrentTenant() tenant: TenantContext,
    @Param('viewCode') viewCode: string,
    @Param('viewId', ParseUUIDPipe) viewId: string,
    @Body(new ZodValidationPipe(UpsertViewPreferenceRequestSchema))
    body: ReturnType<typeof UpsertViewPreferenceRequestSchema.parse>,
  ) {
    return this.propertyService.updateView(tenant, viewCode, viewId, body);
  }

  @Delete('views/:viewCode/:viewId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteView(
    @CurrentTenant() tenant: TenantContext,
    @Param('viewCode') viewCode: string,
    @Param('viewId', ParseUUIDPipe) viewId: string,
  ) {
    await this.propertyService.deleteView(tenant, viewId, viewCode);
  }
}

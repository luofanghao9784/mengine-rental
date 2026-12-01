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
import {
  AUTH_CODES,
  BatchAssignEmployeesRequestSchema,
  BatchCloseEmployeesRequestSchema,
  BatchImportEmployeesRequestSchema,
  BatchScopePositionRequestSchema,
  BatchTransferPositionRequestSchema,
  CopyPositionRequestSchema,
  CoreFieldMatrixSchema,
  CreateDepartmentRequestSchema,
  CreateMemberRequestSchema,
  CreateRbacEmployeeRequestSchema,
  CreateStoreGroupRequestSchema,
  CreateStoreRequestSchema,
  FaceVerifyConfigSchema,
  ERROR_CODES,
  InviteRegisterEmployeeRequestSchema,
  LoginRequestSchema,
  MergePositionsRequestSchema,
  RefreshTokenRequestSchema,
  ResetEmployeePasswordRequestSchema,
  ResignTransferRequestSchema,
  SwitchCompanyRequestSchema,
  SwitchWorkContextRequestSchema,
  ToggleEmployeeStatusRequestSchema,
  TransferDepartmentMembersRequestSchema,
  UpdateDepartmentRequestSchema,
  UpdateMemberAssignmentRequestSchema,
  UpdateRbacEmployeeRequestSchema,
  UpsertPositionRequestSchema,
} from '@mengine/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { DomainHttpException, paginated } from '../../common/http-envelope';
import { CurrentTenant, Public, RequirePermission, type TenantContext } from '../../common/tenant.context';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { IamService } from './iam.service';
import { RbacAdminService, type RbacAuditTab, type RbacDeptTreeNode } from './rbac-admin.service';

@Controller('api/v1')
export class IamController {
  constructor(
    private readonly iamService: IamService,
    private readonly rbacAdminService: RbacAdminService,
  ) {}

  @Public()
  @Post('auth/login')
  @HttpCode(HttpStatus.OK)
  login(
    @Body(new ZodValidationPipe(LoginRequestSchema)) body: ReturnType<typeof LoginRequestSchema.parse>,
    @Req() req: FastifyRequest,
  ) {
    return this.iamService.login(body, req.ip);
  }

  @Post('auth/switch-company')
  @HttpCode(HttpStatus.OK)
  switchCompany(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(SwitchCompanyRequestSchema)) body: ReturnType<typeof SwitchCompanyRequestSchema.parse>,
  ) {
    return this.iamService.switchCompany(tenant, body.companyId);
  }

  @Public()
  @Post('auth/refresh')
  @HttpCode(HttpStatus.OK)
  refresh(
    @Body(new ZodValidationPipe(RefreshTokenRequestSchema)) body: ReturnType<typeof RefreshTokenRequestSchema.parse>,
  ) {
    return this.iamService.refreshTokens(body.refreshToken);
  }

  @Post('auth/logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(@CurrentTenant() tenant: TenantContext) {
    const result = await this.iamService.logout(tenant);
    if (result === 'replaced') {
      throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.SESSION_REPLACED, '当前会话已切换企业');
    }
    if (result === 'inactive') {
      throw new DomainHttpException(HttpStatus.GONE, ERROR_CODES.SESSION_INACTIVE, '原会话已失效，请重新验证登录身份');
    }
  }

  @Get('auth/me')
  me(@CurrentTenant() tenant: TenantContext) {
    return this.iamService.getSessionProfile(tenant);
  }

  @Get('auth/work-context')
  getWorkContext(@CurrentTenant() tenant: TenantContext) {
    return tenant.workContextOptions;
  }

  @Put('auth/work-context')
  switchWorkContext(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(SwitchWorkContextRequestSchema))
    body: ReturnType<typeof SwitchWorkContextRequestSchema.parse>,
  ) {
    return this.iamService.switchWorkContext(tenant, body);
  }

  @Get('auth/work-context/stores')
  listWorkStores(@CurrentTenant() tenant: TenantContext) {
    return this.iamService.listWorkStores(tenant);
  }

  @Get('tenant/quotas')
  @RequirePermission(AUTH_CODES.MODULE_SYSTEM)
  listQuotas(@CurrentTenant() tenant: TenantContext) {
    return this.iamService.listQuotas(tenant.companyId);
  }

  @Get('tenant/feature-flags')
  listFeatureFlags(@CurrentTenant() tenant: TenantContext) {
    return this.iamService.listFeatureFlags(tenant.companyId);
  }

  @Get('org/cities')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  listCities(@CurrentTenant() tenant: TenantContext) {
    return this.iamService.listCities(tenant.companyId);
  }

  @Get('org/stores')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  async listStores(
    @CurrentTenant() tenant: TenantContext,
    @Query('cityId') cityId?: string,
    @Query('page') pageStr?: string,
    @Query('pageSize') pageSizeStr?: string,
  ) {
    const page = Math.max(1, Number(pageStr || 1));
    const pageSize = Math.min(100, Math.max(1, Number(pageSizeStr || 20)));
    const { items, total } = await this.iamService.listStores(tenant.companyId, cityId, page, pageSize);
    return paginated(items, page, pageSize, total);
  }

  @Post('org/stores')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  createStore(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateStoreRequestSchema)) body: ReturnType<typeof CreateStoreRequestSchema.parse>,
  ) {
    return this.iamService.createStore(tenant, body);
  }

  @Get('org/groups')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  listGroups(@CurrentTenant() tenant: TenantContext, @Query('storeId') storeId?: string) {
    return this.iamService.listGroups(tenant.companyId, storeId);
  }

  @Post('org/groups')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  createGroup(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateStoreGroupRequestSchema))
    body: ReturnType<typeof CreateStoreGroupRequestSchema.parse>,
  ) {
    return this.iamService.createGroup(tenant.companyId, body);
  }

  @Get('org/tree')
  getOrgTree(@CurrentTenant() tenant: TenantContext) {
    return this.iamService.getOrganizationTree(tenant.companyId);
  }

  @Get('org/members')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  async listMembers(
    @CurrentTenant() tenant: TenantContext,
    @Query('storeId') storeId?: string,
    @Query('employmentStatus') employmentStatus?: string,
    @Query('page') pageStr?: string,
    @Query('pageSize') pageSizeStr?: string,
  ) {
    const page = Math.max(1, Number(pageStr || 1));
    const pageSize = Math.min(100, Math.max(1, Number(pageSizeStr || 20)));
    const { items, total } = await this.iamService.listMembers(
      tenant.companyId,
      { storeId, employmentStatus },
      page,
      pageSize,
    );
    return paginated(items, page, pageSize, total);
  }

  @Post('org/members')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  onboardMember(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateMemberRequestSchema)) body: ReturnType<typeof CreateMemberRequestSchema.parse>,
  ) {
    return this.iamService.onboardMember(tenant.companyId, body);
  }

  @Patch('org/members/:memberId')
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  updateMemberAssignment(
    @CurrentTenant() tenant: TenantContext,
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Body(new ZodValidationPipe(UpdateMemberAssignmentRequestSchema))
    body: ReturnType<typeof UpdateMemberAssignmentRequestSchema.parse>,
  ) {
    return this.iamService.updateMemberAssignment(tenant.companyId, memberId, body);
  }

  @Post('org/members/:memberId/resign-transfer')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.SYSTEM_ORG_MANAGE)
  resignAndTransfer(
    @CurrentTenant() tenant: TenantContext,
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Body(new ZodValidationPipe(ResignTransferRequestSchema))
    body: ReturnType<typeof ResignTransferRequestSchema.parse>,
  ) {
    return this.iamService.resignAndTransfer(tenant, memberId, body);
  }

  // ==========================================================================
  // RBAC PERMISSION CENTER — DEPARTMENTS
  // ==========================================================================

  @Get('rbac/departments')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  getDepartmentTree(@CurrentTenant() tenant: TenantContext): Promise<{
    companyName: string;
    totalActiveCount: number;
    totalDisabledCount: number;
    departments: RbacDeptTreeNode[];
    flatDepartments: Omit<RbacDeptTreeNode, 'children'>[];
  }> {
    return this.rbacAdminService.getDepartmentTree(tenant.companyId);
  }

  @Post('rbac/departments')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  createDepartment(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateDepartmentRequestSchema))
    body: ReturnType<typeof CreateDepartmentRequestSchema.parse>,
  ) {
    return this.rbacAdminService.createDepartment(tenant, body);
  }

  @Patch('rbac/departments/:id')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  updateDepartment(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UpdateDepartmentRequestSchema))
    body: ReturnType<typeof UpdateDepartmentRequestSchema.parse>,
  ) {
    return this.rbacAdminService.updateDepartment(tenant, id, body);
  }

  @Post('rbac/departments/:id/transfer-members')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  transferDepartmentMembers(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(TransferDepartmentMembersRequestSchema))
    body: ReturnType<typeof TransferDepartmentMembersRequestSchema.parse>,
  ) {
    return this.rbacAdminService.transferDepartmentMembers(tenant, id, body);
  }

  @Delete('rbac/departments/:id')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  deleteDepartment(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.rbacAdminService.deleteDepartment(tenant, id);
  }

  // ==========================================================================
  // RBAC PERMISSION CENTER — EMPLOYEES & UNASSIGNED QUEUE
  // ==========================================================================

  @Get('rbac/employees/export')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  async exportEmployees(
    @CurrentTenant() tenant: TenantContext,
    @Res() reply: FastifyReply,
    @Query('status') status?: 'ACTIVE' | 'DISABLED' | 'UNASSIGNED' | 'ALL',
    @Query('keyword') keyword?: string,
    @Query('departmentId') departmentId?: string,
    @Query('storeId') storeId?: string,
    @Query('positionId') positionId?: string,
  ) {
    const buffer = await this.rbacAdminService.exportEmployeesXlsx(tenant.companyId, {
      status,
      keyword,
      departmentId,
      storeId,
      positionId,
    });
    const fileName = encodeURIComponent(`员工授权名单_${new Date().toISOString().slice(0, 10)}.xlsx`);
    reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename*=UTF-8''${fileName}`)
      .send(buffer);
  }

  @Post('rbac/employees/batch-close')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  batchCloseEmployees(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(BatchCloseEmployeesRequestSchema))
    body: ReturnType<typeof BatchCloseEmployeesRequestSchema.parse>,
  ) {
    return this.rbacAdminService.batchCloseEmployees(tenant, body.memberIds);
  }

  @Post('rbac/employees/batch-assign')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  batchAssignEmployees(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(BatchAssignEmployeesRequestSchema))
    body: ReturnType<typeof BatchAssignEmployeesRequestSchema.parse>,
  ) {
    return this.rbacAdminService.batchAssignEmployees(tenant, body);
  }

  @Post('rbac/employees/batch-import')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  batchImportEmployees(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(BatchImportEmployeesRequestSchema))
    body: ReturnType<typeof BatchImportEmployeesRequestSchema.parse>,
  ) {
    return this.rbacAdminService.batchImportEmployees(tenant, body.rows);
  }

  @Get('rbac/employees')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  listRbacEmployees(
    @CurrentTenant() tenant: TenantContext,
    @Query('status') status?: 'ACTIVE' | 'DISABLED' | 'UNASSIGNED' | 'ALL',
    @Query('departmentId') departmentId?: string,
    @Query('cityId') cityId?: string,
    @Query('storeId') storeId?: string,
    @Query('groupId') groupId?: string,
    @Query('positionId') positionId?: string,
    @Query('keyword') keyword?: string,
    @Query('recentOnly') recentOnly?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.rbacAdminService.listEmployees(tenant.companyId, {
      status,
      departmentId,
      cityId,
      storeId,
      groupId,
      positionId,
      keyword,
      recentOnly: recentOnly === 'true',
      page: page ? Number(page) : 1,
      pageSize: pageSize ? Number(pageSize) : 20,
    });
  }

  @Post('rbac/employees')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  createRbacEmployee(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateRbacEmployeeRequestSchema))
    body: ReturnType<typeof CreateRbacEmployeeRequestSchema.parse>,
  ) {
    return this.rbacAdminService.createEmployee(tenant, body, false);
  }

  @Get('rbac/employees/:id')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  getRbacEmployeeDetail(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.rbacAdminService.getEmployeeDetail(tenant.companyId, id);
  }

  @Patch('rbac/employees/:id')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  updateRbacEmployee(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UpdateRbacEmployeeRequestSchema))
    body: ReturnType<typeof UpdateRbacEmployeeRequestSchema.parse>,
  ) {
    return this.rbacAdminService.updateEmployee(tenant, id, body);
  }

  @Patch('rbac/employees/:id/status')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  toggleRbacEmployeeStatus(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(ToggleEmployeeStatusRequestSchema))
    body: ReturnType<typeof ToggleEmployeeStatusRequestSchema.parse>,
  ) {
    return this.rbacAdminService.toggleEmployeeStatus(tenant, id, body.isDisabled);
  }

  @Post('rbac/employees/:id/reset-password')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  resetRbacEmployeePassword(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(ResetEmployeePasswordRequestSchema))
    body: ReturnType<typeof ResetEmployeePasswordRequestSchema.parse>,
  ) {
    return this.rbacAdminService.resetEmployeePassword(tenant, id, body.newPassword);
  }

  @Delete('rbac/employees/:id')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  deleteRbacEmployee(@CurrentTenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.rbacAdminService.deleteEmployee(tenant, id);
  }

  @Get('rbac/invite-qr')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  getInviteQr(@CurrentTenant() tenant: TenantContext) {
    return this.rbacAdminService.getInviteQrInfo(tenant);
  }

  @Post('rbac/invite-register')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  inviteRegister(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(InviteRegisterEmployeeRequestSchema))
    body: ReturnType<typeof InviteRegisterEmployeeRequestSchema.parse>,
  ) {
    return this.rbacAdminService.registerViaInvite(tenant, body);
  }

  // ==========================================================================
  // RBAC PERMISSION CENTER — POSITIONS, TEMPLATES, MERGE, LOOKUP
  // ==========================================================================

  @Get('rbac/position-templates')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  getPositionTemplates() {
    return this.rbacAdminService.getPositionTemplates();
  }

  @Get('rbac/positions/merge-candidates')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  getMergeCandidateGroups(@CurrentTenant() tenant: TenantContext) {
    return this.rbacAdminService.getMergeCandidateGroups(tenant.companyId);
  }

  @Post('rbac/positions/merge')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  mergePositions(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(MergePositionsRequestSchema))
    body: ReturnType<typeof MergePositionsRequestSchema.parse>,
  ) {
    return this.rbacAdminService.mergePositions(tenant, body);
  }

  @Get('rbac/positions')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  listPositions(@CurrentTenant() tenant: TenantContext, @Query('keyword') keyword?: string) {
    return this.iamService.listPositions(tenant.companyId, keyword);
  }

  @Post('rbac/positions')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  createPosition(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(UpsertPositionRequestSchema))
    body: ReturnType<typeof UpsertPositionRequestSchema.parse>,
  ) {
    return this.iamService.upsertPosition(tenant, null, body);
  }

  @Get('rbac/positions/:positionId')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  getPositionDetail(@CurrentTenant() tenant: TenantContext, @Param('positionId', ParseUUIDPipe) positionId: string) {
    return this.iamService.getPositionDetail(tenant.companyId, positionId);
  }

  @Put('rbac/positions/:positionId')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  updatePosition(
    @CurrentTenant() tenant: TenantContext,
    @Param('positionId', ParseUUIDPipe) positionId: string,
    @Body(new ZodValidationPipe(UpsertPositionRequestSchema))
    body: ReturnType<typeof UpsertPositionRequestSchema.parse>,
  ) {
    return this.iamService.upsertPosition(tenant, positionId, body);
  }

  @Post('rbac/positions/:positionId/copy')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  copyPosition(
    @CurrentTenant() tenant: TenantContext,
    @Param('positionId', ParseUUIDPipe) positionId: string,
    @Body(new ZodValidationPipe(CopyPositionRequestSchema))
    body: ReturnType<typeof CopyPositionRequestSchema.parse>,
  ) {
    return this.rbacAdminService.copyPosition(tenant, positionId, body);
  }

  @Post('rbac/positions/:positionId/batch-transfer')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  batchTransferPositionMembers(
    @CurrentTenant() tenant: TenantContext,
    @Param('positionId', ParseUUIDPipe) positionId: string,
    @Body(new ZodValidationPipe(BatchTransferPositionRequestSchema))
    body: ReturnType<typeof BatchTransferPositionRequestSchema.parse>,
  ) {
    return this.rbacAdminService.batchTransferPositionMembers(tenant, positionId, body);
  }

  @Post('rbac/positions/:positionId/batch-scope')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  batchPropagateScope(
    @CurrentTenant() tenant: TenantContext,
    @Param('positionId', ParseUUIDPipe) positionId: string,
    @Body(new ZodValidationPipe(BatchScopePositionRequestSchema))
    body: ReturnType<typeof BatchScopePositionRequestSchema.parse>,
  ) {
    return this.rbacAdminService.batchPropagateScope(tenant, positionId, body.targetPositionIds);
  }

  @Delete('rbac/positions/:positionId')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  deletePosition(@CurrentTenant() tenant: TenantContext, @Param('positionId', ParseUUIDPipe) positionId: string) {
    return this.rbacAdminService.deletePosition(tenant, positionId);
  }

  @Get('rbac/permission-catalog')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  getPermissionCatalog() {
    return this.iamService.getPermissionCatalog();
  }

  @Get('rbac/permission-lookup')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  lookupPermissionHolders(@CurrentTenant() tenant: TenantContext, @Query('authCode') authCode: string) {
    return this.rbacAdminService.lookupPermissionHolders(tenant.companyId, authCode || '');
  }

  // ==========================================================================
  // RBAC PERMISSION CENTER — GLOBAL MODALS (核心字段 / 人脸识别 / 5-TAB 操作日志)
  // ==========================================================================

  @Get('rbac/core-fields')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  getCoreFieldConfig(@CurrentTenant() tenant: TenantContext) {
    return this.rbacAdminService.getCoreFieldConfig(tenant.companyId);
  }

  @Put('rbac/core-fields')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  updateCoreFieldConfig(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CoreFieldMatrixSchema)) body: ReturnType<typeof CoreFieldMatrixSchema.parse>,
  ) {
    return this.rbacAdminService.updateCoreFieldConfig(tenant, body);
  }

  @Get('rbac/face-verify')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  getFaceVerifyConfig(@CurrentTenant() tenant: TenantContext) {
    return this.rbacAdminService.getFaceVerifyConfig(tenant.companyId);
  }

  @Put('rbac/face-verify')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  updateFaceVerifyConfig(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(FaceVerifyConfigSchema)) body: ReturnType<typeof FaceVerifyConfigSchema.parse>,
  ) {
    return this.rbacAdminService.updateFaceVerifyConfig(tenant, body);
  }

  @Get('rbac/audit-logs')
  @RequirePermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)
  listAuditLogs(
    @CurrentTenant() tenant: TenantContext,
    @Query('tab') tab?: RbacAuditTab,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('operator') operator?: string,
    @Query('actionType') actionType?: string,
    @Query('target') target?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.rbacAdminService.listAuditLogs(tenant.companyId, {
      tab,
      startDate,
      endDate,
      operator,
      actionType,
      target,
      page: page ? Number(page) : 1,
      pageSize: pageSize ? Number(pageSize) : 20,
    });
  }
}

import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { JwtAuthGuard, RbacGuard } from './common/auth.guards';
import { GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from './common/http-envelope';
import { TenantPrismaService } from './common/tenant-prisma.service';
import { HealthController } from './health.controller';
import { ContractController } from './modules/contract/contract.controller';
import { ContractService } from './modules/contract/contract.service';
import { CrmController } from './modules/crm/crm.controller';
import { CrmService } from './modules/crm/crm.service';
import { ArrearsController } from './modules/finance/arrears.controller';
import { ArrearsService } from './modules/finance/arrears.service';
import { FinanceController } from './modules/finance/finance.controller';
import { IncomePlanController } from './modules/finance/income-plan.controller';
import { FinanceExcelService } from './modules/finance/finance-excel.service';
import { FinanceService } from './modules/finance/finance.service';
import { IncomePlanService } from './modules/finance/income-plan.service';
import { GovernanceController } from './modules/governance/governance.controller';
import { GovernanceService } from './modules/governance/governance.service';
import { IamController } from './modules/iam/iam.controller';
import { IamService } from './modules/iam/iam.service';
import { RbacAdminService } from './modules/iam/rbac-admin.service';
import { IotController } from './modules/iot/iot.controller';
import { IotService } from './modules/iot/iot.service';
import { LeaseExtensionsController } from './modules/operations/lease-extensions.controller';
import { LeasingSubmenusController } from './modules/operations/leasing-submenus.controller';
import { LeasingSubmenusService } from './modules/operations/leasing-submenus.service';
import { MarketingBusinessController } from './modules/operations/marketing-business.controller';
import { OperationsController } from './modules/operations/operations.controller';
import { OperationsService } from './modules/operations/operations.service';
import { QftAdminWechatService } from './modules/operations/qft-admin-wechat.service';
import { QftLeaseExtensionsService } from './modules/operations/qft-lease-extensions.service';
import { QftMarketingBusinessService } from './modules/operations/qft-marketing-business.service';
import { WorkbenchService } from './modules/operations/workbench.service';
import { PropertyController } from './modules/property/property.controller';
import { PropertyService } from './modules/property/property.service';
import { RoomMediaService } from './modules/property/room-media.service';

@Module({
  controllers: [
    HealthController,
    IamController,
    PropertyController,
    ContractController,
    FinanceController,
    IncomePlanController,
    GovernanceController,
    CrmController,
    IotController,
    OperationsController,
    MarketingBusinessController,
    LeaseExtensionsController,
    LeasingSubmenusController,
    ArrearsController,
  ],
  providers: [
    TenantPrismaService,
    IamService,
    RbacAdminService,
    PropertyService,
    RoomMediaService,
    ContractService,
    FinanceService,
    FinanceExcelService,
    IncomePlanService,
    GovernanceService,
    CrmService,
    IotService,
    OperationsService,
    QftAdminWechatService,
    QftMarketingBusinessService,
    QftLeaseExtensionsService,
    LeasingSubmenusService,
    WorkbenchService,
    ArrearsService,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RbacGuard },
    { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor },
    { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter },
  ],
})
export class AppModule {}

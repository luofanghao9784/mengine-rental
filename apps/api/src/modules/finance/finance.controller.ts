import { Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import {
  AUTH_CODES,
  BatchRemindBillsRequestSchema,
  BatchSettleBillsRequestSchema,
  CreateEntrustPayoutRequestSchema,
  CreateFinanceBillItemInputSchema,
  CreateFinanceBillRequestSchema,
  CreateFinanceCollectionRecordRequestSchema,
  CreateLedgerEntryRequestSchema,
  CreateInvoiceRequestSchema,
  CreateWalletRequestSchema,
  DeleteFinanceBillRequestSchema,
  ExcelImportPayloadSchema,
  FlowAuditTransitionRequestSchema,
  FlowBatchAuditTransitionRequestSchema,
  ReverseFlowRequestSchema,
  SettleBillRequestSchema,
  UpdateFinanceBillRequestSchema,
  UpdateInvoiceStatusRequestSchema,
  uuidSchema,
} from '@mengine/contracts';
import { z } from 'zod';
import { sendExcelReply } from '../../common/excel.util';
import { paginated } from '../../common/http-envelope';
import { CurrentTenant, RequirePermission, type TenantContext } from '../../common/tenant.context';
import { ParseOptionalUuidPipe, ZodValidationPipe } from '../../common/zod-validation.pipe';
import { FinanceExcelService } from './finance-excel.service';
import { parseFinanceDateRange, parseFinanceFlowCashierStatus, parseFinancePagination } from './finance-query-params';
import { FinanceService } from './finance.service';

const CreateRoomArrearsRequestSchema = CreateFinanceBillRequestSchema
  .pick({ storeId: true, housingId: true, counterpartyName: true, tradeDate: true })
  .partial({ counterpartyName: true, tradeDate: true })
  .extend({
    roomId: uuidSchema,
    items: z.array(CreateFinanceBillItemInputSchema.partial({ itemTradeDate: true })).min(1),
  })
  .strict();

@Controller('api/v1/finance')
export class FinanceController {
  constructor(
    private readonly financeService: FinanceService,
    private readonly financeExcelService: FinanceExcelService,
  ) {}

  @Get('bills')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_VIEW)
  async listBills(
    @CurrentTenant() tenant: TenantContext,
    @Query('tradeDirection') tradeDirection?: string,
    @Query('billStatus') billStatus?: string,
    @Query('quickFilter') quickFilter?: string,
    @Query('keyword') keyword?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('sourceType') sourceType?: string,
    @Query('businessType') businessType?: string,
    @Query('salesmanMemberId', new ParseOptionalUuidPipe('salesmanMemberId')) salesmanMemberId?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('page') pageStr?: string,
    @Query('pageSize') pageSizeStr?: string,
  ) {
    const { page, pageSize } = parseFinancePagination(pageStr, pageSizeStr);
    const range = parseFinanceDateRange(startDate, endDate);
    const { items, total } = await this.financeService.listBills(
      tenant,
      {
        tradeDirection, billStatus, quickFilter, keyword, storeId, sourceType, businessType, salesmanMemberId,
        startDate: range.startDate, endDate: range.endDate,
      },
      page,
      pageSize,
    );
    return paginated(items, page, pageSize, total);
  }

  @Post('bills')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_CREATE)
  createBill(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateFinanceBillRequestSchema))
    body: ReturnType<typeof CreateFinanceBillRequestSchema.parse>,
  ) {
    return this.financeService.createBill(tenant, body);
  }

  @Post('bills/room-arrears')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_CREATE)
  createRoomArrears(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateRoomArrearsRequestSchema))
    body: ReturnType<typeof CreateRoomArrearsRequestSchema.parse>,
  ) {
    return this.financeService.createRoomArrears(tenant, body);
  }

  @Post('ledger-entries')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_CREATE)
  createLedgerEntry(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateLedgerEntryRequestSchema))
    body: ReturnType<typeof CreateLedgerEntryRequestSchema.parse>,
  ) {
    return this.financeService.createLedgerEntry(tenant, body);
  }

  @Get('bills/export')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_VIEW)
  async exportBillsExcel(
    @CurrentTenant() tenant: TenantContext,
    @Res() reply: FastifyReply,
    @Query('viewMode') viewMode?: string,
    @Query('quickFilter') quickFilter?: string,
    @Query('keyword') keyword?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
  ) {
    const file = await this.financeExcelService.exportBillsExcel(tenant, {
      viewMode,
      quickFilter,
      keyword,
      storeId,
    });
    sendExcelReply(reply, file.filename, file.buffer);
  }

  @Get('bills/import-template')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_CREATE)
  downloadBillsImportTemplate(@Res() reply: FastifyReply) {
    const file = this.financeExcelService.buildBillsImportTemplate();
    sendExcelReply(reply, file.filename, file.buffer);
  }

  @Post('bills/import')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_CREATE)
  importBillsFromExcel(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(ExcelImportPayloadSchema))
    body: ReturnType<typeof ExcelImportPayloadSchema.parse>,
  ) {
    return this.financeExcelService.importBillsFromExcel(tenant, body);
  }

  @Get('bills/balance-summary')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_VIEW)
  getBillsBalanceSummary(
    @CurrentTenant() tenant: TenantContext,
    @Query('tradeDirection') tradeDirection?: string,
    @Query('billStatus') billStatus?: string,
    @Query('quickFilter') quickFilter?: string,
    @Query('keyword') keyword?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('sourceType') sourceType?: string,
    @Query('businessType') businessType?: string,
    @Query('salesmanMemberId', new ParseOptionalUuidPipe('salesmanMemberId')) salesmanMemberId?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    const range = parseFinanceDateRange(startDate, endDate);
    return this.financeService.getBillsBalanceSummary(tenant, {
      tradeDirection,
      billStatus,
      quickFilter,
      keyword,
      storeId,
      sourceType,
      businessType,
      salesmanMemberId,
      startDate: range.startDate,
      endDate: range.endDate,
    });
  }

  @Get('bills/:billId')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_VIEW)
  getBillDetail(@CurrentTenant() tenant: TenantContext, @Param('billId', ParseUUIDPipe) billId: string) {
    return this.financeService.getBillDetail(tenant, billId);
  }

  @Get('bills/:billId/collection-records')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_VIEW)
  listCollectionRecords(
    @CurrentTenant() tenant: TenantContext,
    @Param('billId', ParseUUIDPipe) billId: string,
    @Query('all') all?: string,
  ) {
    return this.financeService.listCollectionRecords(tenant, billId, {
      all: all === 'true' || all === '1',
    });
  }

  @Post('bills/:billId/collection-records')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_CREATE)
  createCollectionRecord(
    @CurrentTenant() tenant: TenantContext,
    @Param('billId', ParseUUIDPipe) billId: string,
    @Body(new ZodValidationPipe(CreateFinanceCollectionRecordRequestSchema))
    body: ReturnType<typeof CreateFinanceCollectionRecordRequestSchema.parse>,
  ) {
    return this.financeService.createCollectionRecord(tenant, billId, body);
  }

  @Delete('bills/:billId/collection-records/:recordId')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.FINANCE_BILL_VIEW)
  deleteCollectionRecord(
    @CurrentTenant() tenant: TenantContext,
    @Param('billId', ParseUUIDPipe) billId: string,
    @Param('recordId', ParseUUIDPipe) recordId: string,
  ) {
    return this.financeService.deleteCollectionRecord(tenant, billId, recordId);
  }

  @Patch('bills/:billId')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_CREATE)
  updateBill(
    @CurrentTenant() tenant: TenantContext,
    @Param('billId', ParseUUIDPipe) billId: string,
    @Body(new ZodValidationPipe(UpdateFinanceBillRequestSchema))
    body: ReturnType<typeof UpdateFinanceBillRequestSchema.parse>,
  ) {
    return this.financeService.updateBill(tenant, billId, body);
  }

  @Delete('bills/:billId')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.FINANCE_BILL_CREATE)
  deleteBill(
    @CurrentTenant() tenant: TenantContext,
    @Param('billId', ParseUUIDPipe) billId: string,
    @Body(new ZodValidationPipe(DeleteFinanceBillRequestSchema))
    body: ReturnType<typeof DeleteFinanceBillRequestSchema.parse>,
  ) {
    return this.financeService.deleteBill(tenant, billId, body);
  }

  @Post('bills/:billId/settle')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.FINANCE_BILL_SETTLE)
  settleBill(
    @CurrentTenant() tenant: TenantContext,
    @Param('billId', ParseUUIDPipe) billId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body(new ZodValidationPipe(SettleBillRequestSchema)) body: ReturnType<typeof SettleBillRequestSchema.parse>,
  ) {
    return this.financeService.settleBill(tenant, billId, idempotencyKey, body);
  }

  @Post('bills/batch-settle')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.FINANCE_BILL_SETTLE)
  batchSettle(
    @CurrentTenant() tenant: TenantContext,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body(new ZodValidationPipe(BatchSettleBillsRequestSchema))
    body: ReturnType<typeof BatchSettleBillsRequestSchema.parse>,
  ) {
    return this.financeService.batchSettleBills(tenant, idempotencyKey, body);
  }

  @Get('flows')
  @RequirePermission(AUTH_CODES.FINANCE_FLOW_VIEW)
  async listFlows(
    @CurrentTenant() tenant: TenantContext,
    @Query('finalAuditStatus') finalAuditStatus?: string,
    @Query('ledgerStatus') ledgerStatus?: string,
    @Query('cashierStatus') cashierStatus?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('tradeDirection') tradeDirection?: string,
    @Query('paymentMethodCode') paymentMethodCode?: string,
    @Query('natureCode') natureCode?: string,
    @Query('keyword') keyword?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('page') pageStr?: string,
    @Query('pageSize') pageSizeStr?: string,
  ) {
    const { page, pageSize } = parseFinancePagination(pageStr, pageSizeStr);
    const range = parseFinanceDateRange(startDate, endDate);
    const { items, total } = await this.financeService.listFlows(
      tenant,
      {
        finalAuditStatus, ledgerStatus, cashierStatus: parseFinanceFlowCashierStatus(cashierStatus),
        storeId, tradeDirection, paymentMethodCode, natureCode, keyword,
        startDate: range.startDate, endDate: range.endDate,
      },
      page,
      pageSize,
    );
    return paginated(items, page, pageSize, total);
  }

  @Get('flows/summary')
  @RequirePermission(AUTH_CODES.FINANCE_FLOW_VIEW)
  getFlowListSummary(
    @CurrentTenant() tenant: TenantContext,
    @Query('finalAuditStatus') finalAuditStatus?: string,
    @Query('ledgerStatus') ledgerStatus?: string,
    @Query('cashierStatus') cashierStatus?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('tradeDirection') tradeDirection?: string,
    @Query('paymentMethodCode') paymentMethodCode?: string,
    @Query('natureCode') natureCode?: string,
    @Query('keyword') keyword?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    const range = parseFinanceDateRange(startDate, endDate);
    return this.financeService.getFlowListSummary(tenant, {
      finalAuditStatus,
      ledgerStatus,
      cashierStatus: parseFinanceFlowCashierStatus(cashierStatus),
      storeId,
      tradeDirection,
      paymentMethodCode,
      natureCode,
      keyword,
      startDate: range.startDate,
      endDate: range.endDate,
    });
  }

  @Get('flows/export')
  @RequirePermission(AUTH_CODES.FINANCE_FLOW_VIEW)
  async exportFlowsExcel(
    @CurrentTenant() tenant: TenantContext,
    @Res() reply: FastifyReply,
    @Query('viewMode') viewMode?: string,
    @Query('finalAuditStatus') finalAuditStatus?: string,
    @Query('ledgerStatus') ledgerStatus?: string,
    @Query('cashierStatus') cashierStatus?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('tradeDirection') tradeDirection?: string,
    @Query('paymentMethodCode') paymentMethodCode?: string,
    @Query('natureCode') natureCode?: string,
    @Query('keyword') keyword?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    const range = parseFinanceDateRange(startDate, endDate);
    const file = await this.financeExcelService.exportFlowsExcel(tenant, {
      viewMode, finalAuditStatus, ledgerStatus, cashierStatus: parseFinanceFlowCashierStatus(cashierStatus),
      storeId, tradeDirection, paymentMethodCode, natureCode, keyword,
      startDate: range.startDate, endDate: range.endDate,
    });
    sendExcelReply(reply, file.filename, file.buffer);
  }

  @Get('flows/remark-template')
  @RequirePermission(AUTH_CODES.FINANCE_FLOW_VIEW)
  downloadFlowRemarksTemplate(@Res() reply: FastifyReply) {
    const file = this.financeExcelService.buildFlowRemarksTemplate();
    sendExcelReply(reply, file.filename, file.buffer);
  }

  @Post('flows/import-remarks')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.FINANCE_FLOW_VIEW)
  importFlowRemarks(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(ExcelImportPayloadSchema))
    body: ReturnType<typeof ExcelImportPayloadSchema.parse>,
  ) {
    return this.financeExcelService.importFlowRemarksFromExcel(tenant, body);
  }

  @Post('flows/batch-audit-transition')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.FINANCE_FLOW_VIEW)
  batchTransitionFlowAudit(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(FlowBatchAuditTransitionRequestSchema))
    body: ReturnType<typeof FlowBatchAuditTransitionRequestSchema.parse>,
  ) {
    return this.financeService.batchTransitionFlowAudit(tenant, body);
  }

  @Post('flows/:flowId/audit-transition')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.FINANCE_FLOW_VIEW)
  transitionFlowAudit(
    @CurrentTenant() tenant: TenantContext,
    @Param('flowId', ParseUUIDPipe) flowId: string,
    @Body(new ZodValidationPipe(FlowAuditTransitionRequestSchema))
    body: ReturnType<typeof FlowAuditTransitionRequestSchema.parse>,
  ) {
    return this.financeService.transitionFlowAuditStage(tenant, flowId, body);
  }

  @Post('flows/:flowId/reverse')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.FINANCE_FLOW_REVERSE)
  reverseFlow(
    @CurrentTenant() tenant: TenantContext,
    @Param('flowId', ParseUUIDPipe) flowId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body(new ZodValidationPipe(ReverseFlowRequestSchema)) body: ReturnType<typeof ReverseFlowRequestSchema.parse>,
  ) {
    return this.financeService.reverseFlow(tenant, flowId, idempotencyKey, body);
  }

  @Get('payouts')
  @RequirePermission(AUTH_CODES.FINANCE_PAYOUT_MANAGE)
  async listPayouts(
    @CurrentTenant() tenant: TenantContext,
    @Query('orderStatus') orderStatus?: string,
    @Query('batchNo') batchNo?: string,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('page') pageStr?: string,
    @Query('pageSize') pageSizeStr?: string,
  ) {
    const page = Math.max(1, Number(pageStr || 1));
    const pageSize = Math.min(100, Math.max(1, Number(pageSizeStr || 20)));
    const { items, total } = await this.financeService.listPayouts(
      tenant,
      { orderStatus, batchNo, storeId },
      page,
      pageSize,
    );
    return paginated(items, page, pageSize, total);
  }

  @Post('payouts')
  @RequirePermission(AUTH_CODES.FINANCE_PAYOUT_MANAGE)
  submitPayout(
    @CurrentTenant() tenant: TenantContext,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body(new ZodValidationPipe(CreateEntrustPayoutRequestSchema))
    body: ReturnType<typeof CreateEntrustPayoutRequestSchema.parse>,
  ) {
    return this.financeService.submitEntrustPayout(tenant, idempotencyKey, body);
  }

  @Get('payouts/summary')
  @RequirePermission(AUTH_CODES.FINANCE_PAYOUT_MANAGE)
  getPayoutSummary(
    @CurrentTenant() tenant: TenantContext,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
    @Query('successOnly') successOnly?: string,
  ) {
    return this.financeService.getPayoutSummary(tenant, storeId, successOnly === 'true' || successOnly === '1');
  }

  @Get('payouts/export')
  @RequirePermission(AUTH_CODES.FINANCE_PAYOUT_MANAGE)
  async exportPayoutsExcel(
    @CurrentTenant() tenant: TenantContext,
    @Res() reply: FastifyReply,
    @Query('storeId', new ParseOptionalUuidPipe('storeId')) storeId?: string,
  ) {
    const file = await this.financeExcelService.exportPayoutsExcel(tenant, storeId);
    sendExcelReply(reply, file.filename, file.buffer);
  }

  @Get('payouts/import-template')
  @RequirePermission(AUTH_CODES.FINANCE_PAYOUT_MANAGE)
  downloadPayoutsImportTemplate(@Res() reply: FastifyReply) {
    const file = this.financeExcelService.buildPayoutsImportTemplate();
    sendExcelReply(reply, file.filename, file.buffer);
  }

  @Post('payouts/import')
  @RequirePermission(AUTH_CODES.FINANCE_PAYOUT_MANAGE)
  importPayoutsFromExcel(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(ExcelImportPayloadSchema))
    body: ReturnType<typeof ExcelImportPayloadSchema.parse>,
  ) {
    return this.financeExcelService.importPayoutsFromExcel(tenant, body);
  }

  @Get('arrears/export')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_VIEW)
  async exportArrearsExcel(
    @CurrentTenant() tenant: TenantContext,
    @Res() reply: FastifyReply,
    @Query('counterpartyType') counterpartyType?: string,
  ) {
    const file = await this.financeExcelService.exportArrearsExcel(tenant, counterpartyType);
    sendExcelReply(reply, file.filename, file.buffer);
  }

  @Get('plan/export')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_VIEW)
  async exportPlanExcel(
    @CurrentTenant() tenant: TenantContext,
    @Res() reply: FastifyReply,
    @Query('hasHousing') hasHousing?: string,
  ) {
    const file = await this.financeExcelService.exportPlanExcel(tenant, hasHousing);
    sendExcelReply(reply, file.filename, file.buffer);
  }

  @Get('wallets')
  @RequirePermission(AUTH_CODES.FINANCE_PAYOUT_MANAGE)
  listWallets(@CurrentTenant() tenant: TenantContext) {
    return this.financeService.listWallets(tenant.companyId);
  }

  @Post('wallets')
  @RequirePermission(AUTH_CODES.FINANCE_PAYOUT_MANAGE)
  createWallet(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateWalletRequestSchema)) body: ReturnType<typeof CreateWalletRequestSchema.parse>,
  ) {
    return this.financeService.createWallet(tenant.companyId, body);
  }

  @Get('invoices')
  @RequirePermission(AUTH_CODES.FINANCE_INVOICE_MANAGE)
  async listInvoices(
    @CurrentTenant() tenant: TenantContext,
    @Query('page') pageStr?: string,
    @Query('pageSize') pageSizeStr?: string,
  ) {
    const page = Math.max(1, Number(pageStr || 1));
    const pageSize = Math.min(100, Math.max(1, Number(pageSizeStr || 20)));
    const { items, total } = await this.financeService.listInvoices(tenant, page, pageSize);
    return paginated(items, page, pageSize, total);
  }

  @Post('invoices')
  @RequirePermission(AUTH_CODES.FINANCE_INVOICE_MANAGE)
  createInvoice(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(CreateInvoiceRequestSchema)) body: ReturnType<typeof CreateInvoiceRequestSchema.parse>,
  ) {
    return this.financeService.createInvoice(tenant, body);
  }

  @Patch('invoices/:invoiceId')
  @RequirePermission(AUTH_CODES.FINANCE_INVOICE_MANAGE)
  updateInvoiceStatus(
    @CurrentTenant() tenant: TenantContext,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @Body(new ZodValidationPipe(UpdateInvoiceStatusRequestSchema))
    body: ReturnType<typeof UpdateInvoiceStatusRequestSchema.parse>,
  ) {
    return this.financeService.updateInvoiceStatus(tenant, invoiceId, body);
  }

  @Get('fee-subjects')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_VIEW)
  listFeeSubjects(@CurrentTenant() tenant: TenantContext, @Query('groupCode') groupCode?: string) {
    return this.financeService.listFeeSubjects(tenant.companyId, groupCode);
  }

  @Get('bill-items')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_VIEW)
  async listBillItems(
    @CurrentTenant() tenant: TenantContext,
    @Query('tradeDirection') tradeDirection?: string,
    @Query('billStatus') billStatus?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('page') pageStr?: string,
    @Query('pageSize') pageSizeStr?: string,
  ) {
    const { page, pageSize } = parseFinancePagination(pageStr, pageSizeStr, 20);
    const range = parseFinanceDateRange(startDate, endDate);
    const { items, total } = await this.financeService.listBillItems(
      tenant,
      { tradeDirection, billStatus, startDate: range.startDate, endDate: range.endDate },
      page,
      pageSize,
    );
    return paginated(items, page, pageSize, total);
  }

  @Get('arrears')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_VIEW)
  getArrearsReport(
    @CurrentTenant() tenant: TenantContext,
    @Query('counterpartyType') counterpartyType?: string,
    @Query('minOverdueDays') minOverdueDaysStr?: string,
  ) {
    const minOverdueDays = minOverdueDaysStr ? Number(minOverdueDaysStr) : undefined;
    return this.financeService.getArrearsReport(tenant, { counterpartyType, minOverdueDays });
  }

  @Get('plan')
  @RequirePermission(AUTH_CODES.FINANCE_BILL_VIEW)
  getFinancePlan(@CurrentTenant() tenant: TenantContext, @Query('hasHousing') hasHousing?: string) {
    return this.financeService.getFinancePlan(tenant, hasHousing);
  }

  @Post('bills/batch-remind')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AUTH_CODES.FINANCE_BILL_VIEW)
  batchRemindBills(
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(BatchRemindBillsRequestSchema))
    body: ReturnType<typeof BatchRemindBillsRequestSchema.parse>,
  ) {
    return this.financeService.batchRemindBills(tenant, body);
  }
}

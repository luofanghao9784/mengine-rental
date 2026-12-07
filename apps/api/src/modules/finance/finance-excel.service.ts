import { HttpStatus, Injectable } from '@nestjs/common';
import { AUTH_CODES, ERROR_CODES, formatReserveCustomerShanghaiDate, type WorkContextDto } from '@mengine/contracts';
import { Prisma, type EntrustPayoutOrder } from '@mengine/database';
import { redactMoney, redactSettlementCommentNumbers, toDecimal, toMoneyStr, REDACTED_MONEY } from '@mengine/domain-rules';
import {
  buildFinanceBillScopeWhere,
  buildFinanceFlowScopeWhere,
  buildPrimaryRoomOperationalScopeWhere,
} from '../../common/data-scope.helper';
import {
  buildQftExcelBuffer, type ExcelCell, normalizeExcelDateString, parseUploadedExcelRows, textWithHiddenComment,
} from '../../common/excel.util';
import { DomainHttpException } from '../../common/http-envelope';
import { appendAuditLog } from '../../common/outbox.service';
import type { TenantContext } from '../../common/tenant.context';
import { isUnrestrictedScope, resolveAllowedStoreIds, workStoreWhere } from '../../common/work-context';
import { TenantPrismaService } from '../../common/tenant-prisma.service';
import { overdueBillWhere } from './bill-balance';
import { FinanceService, resolvePayoutAmountVisible, type FinanceFlowListFilters } from './finance.service';
import { stageFlowBatchSize, stageReceiptsByFlow, stageRemarkBillsByFlow, visibleStageFlowIds } from './landlord-stage-receipt';
import { signedAllocationForBillItem } from './finance-allocation-display';
import { billItemSettlementColumns } from './finance-bill-item-export';
import {
  financeBillNameSearchScope,
  flowRemarkBillSelect,
  canViewFlowRemarkName,
  importedFlowRemark,
  loadFinanceRedactionActor,
  normalizeStageRemarkCell,
  projectFlowRemark,
  redactFinanceBillName,
  resolveFinanceBillAmountVisible,
} from './finance-bill-redaction';

export const QFT_BILLS_SUMMARY_HEADERS = [
  '账单编号',
  '房源编号',
  '店面',
  '区域',
  '业务类型',
  '物业地址',
  '收付款人',
  '收付款人电话',
  '应收付日',
  '缴费次数',
  '账单开始日期',
  '账单结束日期',
  '收付标记',
  '账单来源',
  '逾期费用',
  '应收付金额',
  '实收金额',
  '实付金额',
  '收付状态',
  '代金券',
  '定金抵扣',
  '欠款抵扣',
  '优惠',
  '免租期',
  '未生成流水',
  '逾期费减免',
  '抵扣其它账单',
  '业务员',
  '管家',
  '备注',
];

export const QFT_BILLS_ITEMS_HEADERS = [
  '账单编号',
  '账单明细编号',
  '房源编号',
  '店面',
  '区域',
  '业务类型',
  '物业地址',
  '收付款人',
  '收付款人电话',
  '应收付日',
  '缴费次数',
  '账单开始日期',
  '账单结束日期',
  '收付标记',
  '账单明细类型',
  '是否逾期',
  '逾期费用',
  '应收付金额',
  '实收金额',
  '实付金额',
  '收付状态',
  '代金券',
  '定金抵扣',
  '欠款抵扣',
  '优惠',
  '免租期',
  '未生成流水',
  '逾期费减免',
  '抵扣其它账单',
  '业务员',
  '管家',
  '备注',
];

export const QFT_FLOWS_SUMMARY_HEADERS = [
  '财务流水号',
  '城市',
  '店面',
  '分组',
  '区域',
  '房源编号',
  '物业地址',
  '楼栋',
  '单元',
  '门牌号',
  '房间号',
  '收付款人',
  '流水来源',
  '入账日期',
  '应收付时间',
  '登记日期',
  '登记人',
  '收付标记',
  '逾期费',
  '应收付金额',
  '实收金额',
  '实付金额',
  '交易方式',
  '收支账号',
  '在线支付订单号',
  '备注',
  '初审',
  '复审',
  '出纳',
  '代付摘要',
];

export const QFT_FLOWS_ITEMS_HEADERS = [
  '财务流水号',
  '城市',
  '店面',
  '分组',
  '区域',
  '房源编号',
  '物业地址',
  '楼栋',
  '单元',
  '门牌号',
  '房间号',
  '收付款人',
  '流水来源',
  '入账日期',
  '应收付时间',
  '登记日期',
  '登记人',
  '账单开始日期',
  '账单结束日期',
  '流水明细',
  '收支种类',
  '收支原因',
  '收付标记',
  '逾期费',
  '应收付金额',
  '实收金额',
  '实付金额',
  '交易方式',
  '收支账号',
  '在线支付订单号',
  '备注',
  '初审',
  '复审',
  '出纳',
  '终审',
  '代付摘要',
];

const BIZ_LABELS: Record<string, string> = {
  JOINT: '合租',
  WHOLE: '整租',
  CENTRALIZED: '集中式',
};

const PAYMENT_METHOD_ZH: Record<string, string> = {
  wechat_pay: '微信',
  alipay: '支付宝',
  bank_transfer: '银行渠道收付',
  online_collect: '线上收款',
  online_pay: '线上付款',
  cash: '现金',
  other: '其他',
};

const BILL_SOURCE_ZH: Record<string, string> = {
  CONTRACT_CYCLE: '租客账单',
  DEPOSIT_EARNEST: '定金',
  CHECKOUT_SETTLEMENT: '租客退房',
  WORK_ORDER: '维修保洁',
  UTILITY_METER: '水电气',
  MANUAL_ENTRY: '手动记账',
  OTHER_INCOME_EXPEND: '其他收支',
};

function fmtDate(d: Date | null | undefined): string {
  return d ? d.toISOString().slice(0, 10) : '';
}

function fmtDateTime(d: Date | null | undefined): string {
  return d ? d.toISOString().slice(0, 19).replace('T', ' ') : '';
}

/** 流水「入账日期」按上海业务日；账单 tradeDate 是日历日，仍用 fmtDate。 */
function fmtShanghaiDate(d: Date | null | undefined): string {
  return formatReserveCustomerShanghaiDate(d);
}

function flowMoneyCell(amount: Prisma.Decimal | string, amountVisible: boolean): number | string {
  return amountVisible ? Number(amount) : REDACTED_MONEY;
}

function flowPayoutNote(orders: Pick<EntrustPayoutOrder, 'orderNo' | 'finalNetAmount'>[], visible: boolean): string {
  // 有权时沿用流水摘要的 Decimal 原格式（整数不补小数位）。
  return orders.map(p => `${p.orderNo}(¥${visible ? p.finalNetAmount : redactMoney(p.finalNetAmount, visible)})`).join('; ');
}

function formatBillStatusQft(billStatus: string, tradeDirection: string, debtStr: string): string {
  if (billStatus === 'CANCELLED') return '已作废';
  if (debtStr === REDACTED_MONEY) return `待平账：${REDACTED_MONEY}`;
  const debt = Number(debtStr || 0);
  if (debt <= 0 || billStatus === 'SETTLED') return '已平账';
  const sign = tradeDirection === 'RECEIVABLE' ? '+' : '-';
  return `待平账：${sign}${Number(debt.toFixed(2))}`;
}

function formatBillSourceQft(sourceType: string, counterpartyType: string, contractRentType?: string | null): string {
  if (sourceType === 'CONTRACT_CYCLE') {
    return contractRentType === 'LANDLORD_PAYABLE' || counterpartyType === 'LANDLORD' ? '房东账单' : '租客账单';
  }
  return BILL_SOURCE_ZH[sourceType] || '手动记账';
}

function normalizeMoneyCell(raw: string | undefined): string | null {
  const s = (raw || '').replace(/[,，￥¥\s]/g, '').trim();
  if (!s) return null;
  const num = Number(s);
  if (!Number.isFinite(num) || num <= 0) return null;
  return num.toFixed(2);
}

type ExcelRows = ReturnType<typeof parseUploadedExcelRows>['rows'];
const flowDetailAllocationOrder: Prisma.FinanceFlowAllocationOrderByWithRelationInput[] = [{ createdAt: 'asc' }, { id: 'asc' }];
const flowAllocationNote = { header: '财务流水号', author: 'mengine-rental:flow-allocation' };
const flowDetailOnlyHeaders = QFT_FLOWS_ITEMS_HEADERS.filter((h) => !QFT_FLOWS_SUMMARY_HEADERS.includes(h));

function detailRemarkCell(display: string | null, remarkTenantName: string | null, itemRemark?: string | null): string {
  return display || (remarkTenantName === null ? itemRemark ?? '' : '');
}

function detailRemarkEdits(
  rows: ExcelRows, allocations: { id: string; billItem: { remark: string | null } }[],
  display: string, remarkTenantName: string | null,
): { editedRows: ExcelRows } | { unassignedRow: number } {
  const remaining = new Map(allocations.map(({ id, billItem }) =>
    [id, detailRemarkCell(display, remarkTenantName, billItem.remark)] as const));
  const edits = new Set<ExcelRows[number]>();
  const unmarked: ExcelRows = [];
  for (const row of rows) {
    if (row.comment === undefined) {
      unmarked.push(row);
      continue;
    }
    const original = remaining.get(row.comment);
    if (original === undefined) return { unassignedRow: row.rowNo }; // 外笔或重复标识
    if (row.values['备注'] !== original) edits.add(row);
    remaining.delete(row.comment);
  }

  if (unmarked.length) {
    const originals = new Set(remaining.values());
    if (!allocations.length) originals.add(display); // 无分摊时导出一行占位
    if (!originals.size) return { unassignedRow: unmarked[0].rowNo };
    const target = rows[0].values['备注'];
    const fullUniform = rows.length === allocations.length && rows.every(({ values }) => values['备注'] === target);
    for (const row of unmarked) {
      const cell = row.values['备注'];
      if (originals.has(cell)) {
        if (originals.size === 1) continue;
        // 原值不同，但整笔齐全且填成同一值：必有编辑，且无需猜是哪一行。
        if (!fullUniform) return { unassignedRow: row.rowNo };
      }
      edits.add(row);
    }
  }
  return { editedRows: rows.filter((row) => edits.has(row)) };
}

/** 表格没有导出版本；同组既有上次写入值、又可能有上次的回显时，不能据此撤销导入。 */
async function couldUndoRemarkImport(
  tx: Prisma.TransactionClient, companyId: string,
  flow: { id: string; remark: string | null; remarkTenantName: string | null },
  nameVisible: boolean, cell: string, couldBeItemRemark: boolean,
): Promise<boolean> {
  const previous = await tx.financialAuditLog.findFirst({
    where: { companyId, entityType: 'FinanceFlowRecord', entityId: flow.id, actionCode: 'FLOW_REMARK_IMPORTED' },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { beforeState: true, afterState: true },
  });
  if (!previous || (previous.afterState as { remark: string } | null)?.remark !== flow.remark) return false;
  // 历史审计没有姓名模板，不能拿受限员工上传的展示文字与历史原文比较。
  if (flow.remarkTenantName !== null && !nameVisible) return true;
  const before = (previous.beforeState as { remark: string | null } | null)?.remark;
  return cell === (before ?? '') || (!before && couldBeItemRemark);
}

async function* scopedRemarkImportGroups(
  tx: Prisma.TransactionClient, tenant: TenantContext, rowsBySerial: Map<string, ExcelRows>, isItemsReport: boolean,
) {
  const { companyId } = tenant;
  const scope = buildFinanceFlowScopeWhere(tenant);
  const needsReceipt = !isUnrestrictedScope(tenant) && (tenant.dataRange === 'SELF' || tenant.dataRange === 'GROUP' ||
    tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED');
  const stores = needsReceipt ? resolveAllowedStoreIds(tenant) ?? [] : [];
  const select = {
    id: true, serialNumber: true, version: true, tradeDirection: true, remark: true, remarkTenantName: true, remarkTemplate: true,
    storeId: true, natureCode: true, reversedFromFlowId: true, tradeAmount: true, companyServiceFee: true,
    allocations: { select: {
      id: isItemsReport, bill: { select: flowRemarkBillSelect }, billItem: isItemsReport && { select: { remark: true } },
    } },
  } satisfies Prisma.FinanceFlowRecordSelect;
  const serials = [...rowsBySerial.keys()];
  for (let start = 0; start < serials.length; start += stageFlowBatchSize) {
    const batch = serials.slice(start, start + stageFlowBatchSize);
    const direct = await tx.financeFlowRecord.findMany({ where: { companyId, AND: [scope, { serialNumber: { in: batch } }] }, select });
    const bySerial = new Map(direct.map(flow => [flow.serialNumber, flow]));
    const missing = batch.filter(serial => !bySerial.has(serial));
    if (missing.length && stores.length) {
      const candidates = await tx.financeFlowRecord.findMany({
        where: { companyId, storeId: { in: stores }, serialNumber: { in: missing } }, select: { id: true, version: true },
      });
      const ids = await visibleStageFlowIds(tx, tenant, candidates.map(f => f.id));
      if (ids.size) {
        const approved = await tx.financeFlowRecord.findMany({ where: { companyId, id: { in: [...ids] } }, select });
        const versions = new Map(candidates.map(f => [f.id, f.version]));
        for (const flow of approved) {
          // 查证期间若原流已改变，不得用重读的新版本覆盖其备注。
          if (flow.version !== versions.get(flow.id)) {
            throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, '流水已更新，请重新导出');
          }
          bySerial.set(flow.serialNumber, flow);
        }
      }
    }
    // 判字段的原单只供已获行权的流水使用；不根据这次查询增加任何匹配。
    const remarkBills = await stageRemarkBillsByFlow(tx, companyId, [...bySerial.values()]);
    for (const serial of batch) {
      const existing = bySerial.get(serial);
      yield { serial, group: rowsBySerial.get(serial)!, existing, stageBill: existing && remarkBills.get(existing.id) };
    }
  }
}

@Injectable()
export class FinanceExcelService {
  constructor(
    private readonly prisma: TenantPrismaService,
    private readonly financeService: FinanceService,
  ) {}

  private assertExpectedWorkContext(tenant: TenantContext, expected?: WorkContextDto): void {
    if (!expected) return;
    const current = tenant.workContextOptions?.context;
    if (
      !current ||
      current.workScopeMode !== expected.workScopeMode ||
      current.currentWorkCityId !== expected.currentWorkCityId ||
      current.currentWorkStoreId !== expected.currentWorkStoreId
    ) {
      throw new DomainHttpException(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        '当前工作范围已切换，请刷新页面确认目标门店后再导入',
      );
    }
  }

  async exportBillsExcel(
    tenant: TenantContext,
    query: { viewMode?: string; quickFilter?: string; keyword?: string; storeId?: string },
  ): Promise<{ filename: string; buffer: Buffer }> {
    const viewMode = query.viewMode === 'items' ? 'items' : 'summary';
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '').slice(0, 14);

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      let quickWhere: Prisma.FinanceBillWhereInput = {};
      if (query.quickFilter === 'UNSETTLED') {
        quickWhere.billStatus = { in: ['PENDING', 'PARTIAL', 'OVERDUE'] };
      } else if (query.quickFilter === 'RECEIVABLE') {
        quickWhere.tradeDirection = 'RECEIVABLE';
      } else if (query.quickFilter === 'PAYABLE') {
        quickWhere.tradeDirection = 'PAYABLE';
      } else if (query.quickFilter === 'PENDING_RECV') {
        quickWhere.tradeDirection = 'RECEIVABLE';
        quickWhere.billStatus = { in: ['PENDING', 'PARTIAL', 'OVERDUE'] };
      } else if (query.quickFilter === 'PENDING_PAY') {
        quickWhere.tradeDirection = 'PAYABLE';
        quickWhere.billStatus = { in: ['PENDING', 'PARTIAL', 'OVERDUE'] };
      } else if (query.quickFilter === 'PAID_RECV') {
        quickWhere.tradeDirection = 'RECEIVABLE';
        quickWhere.billStatus = 'SETTLED';
      } else if (query.quickFilter === 'PAID_PAY') {
        quickWhere.tradeDirection = 'PAYABLE';
        quickWhere.billStatus = 'SETTLED';
      } else if (query.quickFilter === 'OVERDUE') {
        quickWhere = overdueBillWhere;
      }

      const actor = await loadFinanceRedactionActor(tx, tenant);
      const kw = (query.keyword || '').trim();
      const where: Prisma.FinanceBillWhereInput = {
        AND: [
          buildFinanceBillScopeWhere(tenant),
          quickWhere,
          workStoreWhere(tenant, query.storeId),
          ...(kw
            ? [
                {
                  OR: [
                    { billCode: { contains: kw, mode: 'insensitive' as const } },
                    { ...financeBillNameSearchScope(actor, tenant), counterpartyName: { contains: kw, mode: 'insensitive' as const } },
                    { propertyAddressSnapshot: { contains: kw, mode: 'insensitive' as const } },
                    { houseCodeSnapshot: { contains: kw, mode: 'insensitive' as const } },
                  ],
                },
              ]
            : []),
        ],
      };

      const bills = await tx.financeBill.findMany({
        where,
        include: {
          store: { include: { city: true } },
          housing: { include: { community: true } },
          room: true,
          contract: true,
          salesman: true,
          butler: true,
          items: {
            include: { feeSubject: true },
            orderBy: { createdAt: 'asc' },
          },
        },
        orderBy: [{ tradeDate: 'desc' }, { createdAt: 'desc' }],
        take: 3000,
      });

      if (viewMode === 'items') {
        const rows: Array<Array<string | number>> = [];
        for (const b of bills) {
          const amountVisible = resolveFinanceBillAmountVisible(actor, tenant, b);
          const name = redactFinanceBillName(actor, tenant, b);
          const houseCode = b.houseCodeSnapshot || b.room?.houseCode || b.housing?.houseCode || '';
          const areaName = b.housing?.community?.areaName || b.store.city?.cityName || '';
          const bizLabel = BIZ_LABELS[b.housing?.businessType || b.contract?.businessType || ''] || '其他';
          const address = b.propertyAddressSnapshot || (b.housing ? `${b.housing.community.communityName} ${b.housing.doorNumber}` : '手工记账');
          const phone = b.contract?.counterpartyPhoneMasked || '';
          const statusText = formatBillStatusQft(
            b.billStatus,
            b.tradeDirection,
            amountVisible ? toMoneyStr(b.debtAmount) : REDACTED_MONEY,
          );
          const salesmanName = b.salesman?.displayName || '';
          const butlerName = b.butler?.displayName || '';

          for (const it of b.items) {
            const { tradeLabel, receivedAmount, paidAmount } = billItemSettlementColumns(
              it.tradeDirection,
              redactMoney(it.realAmount, amountVisible) ?? '',
            );
            rows.push([
              b.billCode,
              it.billItemCode,
              houseCode,
              b.store.storeName,
              areaName,
              bizLabel,
              address,
              name,
              phone,
              fmtDate(it.itemTradeDate || b.tradeDate),
              b.billTerm || '',
              fmtDate(it.periodStart || b.billPeriodStart),
              fmtDate(it.periodEnd || b.billPeriodEnd),
              tradeLabel,
              it.feeSubject?.subjectName || it.level2Code,
              b.isOverdue ? '是' : '否',
              amountVisible ? toMoneyStr(it.lateMoney) : REDACTED_MONEY,
              amountVisible ? toMoneyStr(it.amount) : REDACTED_MONEY,
              receivedAmount,
              paidAmount,
              statusText,
              amountVisible ? toMoneyStr(it.couponMoney) : REDACTED_MONEY,
              amountVisible ? toMoneyStr(it.earnestMoney) : REDACTED_MONEY,
              amountVisible ? toMoneyStr(it.arrearsCarryMoney) : REDACTED_MONEY,
              amountVisible ? toMoneyStr(it.discountMoney) : REDACTED_MONEY,
              amountVisible ? toMoneyStr(it.rentFreeMoney) : REDACTED_MONEY,
              amountVisible ? toMoneyStr(it.unfinanceMoney) : REDACTED_MONEY,
              amountVisible ? toMoneyStr(it.reductionLateMoney) : REDACTED_MONEY,
              amountVisible ? toMoneyStr(0) : REDACTED_MONEY,
              salesmanName,
              butlerName,
              it.remark || '',
            ]);
          }
        }
        return {
          filename: `账单明细报表_${stamp}.xlsx`,
          buffer: buildQftExcelBuffer(QFT_BILLS_ITEMS_HEADERS, rows, '第1页'),
        };
      }

      const rows: Array<Array<string | number>> = bills.map((b) => {
        const amountVisible = resolveFinanceBillAmountVisible(actor, tenant, b);
        const isRecv = b.tradeDirection === 'RECEIVABLE';
        const houseCode = b.houseCodeSnapshot || b.room?.houseCode || b.housing?.houseCode || '';
        const areaName = b.housing?.community?.areaName || b.store.city?.cityName || '';
        const bizLabel = BIZ_LABELS[b.housing?.businessType || b.contract?.businessType || ''] || '其他';
        const address = b.propertyAddressSnapshot || (b.housing ? `${b.housing.community.communityName} ${b.housing.doorNumber}` : '手工记账');
        const phone = b.contract?.counterpartyPhoneMasked || '';
        const statusText = formatBillStatusQft(
          b.billStatus,
          b.tradeDirection,
          amountVisible ? toMoneyStr(b.debtAmount) : REDACTED_MONEY,
        );
        const sourceText = formatBillSourceQft(b.sourceType, b.counterpartyType, b.contract?.rentType);

        let coupon = 0;
        let earnest = 0;
        let arrearsCarry = 0;
        let discount = 0;
        let rentFree = 0;
        let unfinance = 0;
        let reductionLate = 0;
        const remarkParts: string[] = [];
        for (const it of b.items) {
          coupon += Number(it.couponMoney);
          earnest += Number(it.earnestMoney);
          arrearsCarry += Number(it.arrearsCarryMoney);
          discount += Number(it.discountMoney);
          rentFree += Number(it.rentFreeMoney);
          unfinance += Number(it.unfinanceMoney);
          reductionLate += Number(it.reductionLateMoney);
          if (it.remark) remarkParts.push(it.remark);
        }
        return [
          b.billCode,
          houseCode,
          b.store.storeName,
          areaName,
          bizLabel,
          address,
          redactFinanceBillName(actor, tenant, b),
          phone,
          fmtDate(b.tradeDate),
          b.billTerm || '',
          fmtDate(b.billPeriodStart),
          fmtDate(b.billPeriodEnd),
          isRecv ? '收' : '付',
          sourceText,
          amountVisible ? toMoneyStr(b.lateFeeAmount) : REDACTED_MONEY,
          amountVisible ? toMoneyStr(b.receivableAmount) : REDACTED_MONEY,
          isRecv ? (amountVisible ? toMoneyStr(b.realAmount) : REDACTED_MONEY) : '',
          !isRecv ? (amountVisible ? toMoneyStr(b.realAmount) : REDACTED_MONEY) : '',
          statusText,
          amountVisible ? toMoneyStr(coupon) : REDACTED_MONEY,
          amountVisible ? toMoneyStr(earnest) : REDACTED_MONEY,
          amountVisible ? toMoneyStr(arrearsCarry) : REDACTED_MONEY,
          amountVisible ? toMoneyStr(discount) : REDACTED_MONEY,
          amountVisible ? toMoneyStr(rentFree) : REDACTED_MONEY,
          amountVisible ? toMoneyStr(unfinance) : REDACTED_MONEY,
          amountVisible ? toMoneyStr(reductionLate) : REDACTED_MONEY,
          amountVisible ? toMoneyStr(0) : REDACTED_MONEY,
          b.salesman?.displayName || '',
          b.butler?.displayName || '',
          Array.from(new Set(remarkParts)).join('；'),
        ];
      });

      return {
        filename: `账单汇总报表_${stamp}.xlsx`,
        buffer: buildQftExcelBuffer(QFT_BILLS_SUMMARY_HEADERS, rows, '第1页'),
      };
    });
  }

  async exportFlowsExcel(
    tenant: TenantContext,
    query: FinanceFlowListFilters & { viewMode?: string },
  ): Promise<{ filename: string; buffer: Buffer }> {
    const viewMode = query.viewMode === 'items' ? 'items' : 'summary';
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '').slice(0, 14);

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const actor = await loadFinanceRedactionActor(tx, tenant);
      const { query: flowQuery } = await this.financeService.resolveFinanceFlowListPage(tx, tenant, query, actor, 0, 3000);
      const payoutVisible = resolvePayoutAmountVisible(actor, tenant);
      const flows = await tx.financeFlowRecord.findMany({
        ...flowQuery,
        include: {
          store: { include: { city: true } },
          wallet: true,
          auditor: true,
          reviewer: true,
          cashier: true,
          finalAuditor: true,
          entrustPayoutOrders: true,
          allocations: {
            orderBy: viewMode === 'items' ? flowDetailAllocationOrder : undefined,
            include: {
              bill: {
                include: {
                  housing: { include: { community: true } },
                  room: true,
                  contract: true,
                },
              },
              billItem: { include: { feeSubject: true } },
            },
          },
        },
      });

      const fmtAudit = (status: string, name?: string | null, passWord = '通过', waitWord = '未审核') =>
        status === 'APPROVED' ? (name ? `${passWord}(${name})` : passWord) : waitWord;

      const remarkBills = await stageRemarkBillsByFlow(tx, tenant.companyId, flows);
      const exportRemark = (flow: typeof flows[number]) => {
        const nameVisible = canViewFlowRemarkName(actor, tenant, flow.allocations.map(({ bill }) => bill));
        const remark = projectFlowRemark(flow, nameVisible);
        const stageBill = remarkBills.get(flow.id);
        // 有已核验的原单才补判金额权限；保留老分摊和普通流水的导出值。
        if (!remark || !stageBill || this.financeService.resolveFlowRemarkAmountVisible(actor, tenant, flow, stageBill)) return remark;
        return redactSettlementCommentNumbers(remark);
      };

      if (viewMode === 'items') {
        const rows: ExcelCell[][] = [];
        for (const f of flows) {
          const isRecv = f.tradeDirection === 'RECEIVABLE';
          const amountVisible = this.financeService.resolveFinanceFlowAmountVisible(actor, f);
          const cashierText =
            f.cashierStatus === 'APPROVED'
              ? isRecv
                ? '已收入'
                : '已支出'
              : isRecv
                ? '未收入'
                : '未支出';
          const payoutNote = flowPayoutNote(f.entrustPayoutOrders, payoutVisible);
          const allocs = f.allocations.length > 0 ? f.allocations : [null];
          const remark = exportRemark(f);

          for (const alloc of allocs) {
            const bill = alloc?.bill;
            const item = alloc?.billItem;
            const housing = bill?.housing;
            const allocatedOrTradeAmount = alloc
              ? signedAllocationForBillItem(alloc.bill.tradeDirection, alloc.billItem.tradeDirection, alloc.allocatedAmount)
              : f.tradeAmount;
            const settledAmount = flowMoneyCell(allocatedOrTradeAmount, amountVisible);
            rows.push([
              alloc ? textWithHiddenComment(f.serialNumber, alloc.id, flowAllocationNote.author) : f.serialNumber,
              f.store.city?.cityName || '',
              f.store.storeName,
              '',
              housing?.community?.areaName || '',
              bill?.houseCodeSnapshot || bill?.room?.houseCode || housing?.houseCode || '',
              bill?.propertyAddressSnapshot || housing?.community?.communityName || '手工记账',
              housing?.building || '',
              housing?.unitName || '',
              housing?.doorNumber || '',
              bill?.room?.roomNumber || '',
              bill ? redactFinanceBillName(actor, tenant, bill) : '',
              bill ? formatBillSourceQft(bill.sourceType, bill.counterpartyType, bill.contract?.rentType) : '手动记账',
              fmtShanghaiDate(f.transactionAt),
              bill?.tradeDate ? fmtDate(bill.tradeDate) : fmtShanghaiDate(f.transactionAt),
              fmtDateTime(f.createdAt),
              f.auditor?.displayName || f.cashier?.displayName || '',
              fmtDate(item?.periodStart || bill?.billPeriodStart),
              fmtDate(item?.periodEnd || bill?.billPeriodEnd),
              item?.feeSubject?.subjectName || item?.level2Code || '综合款项',
              isRecv ? '房租或押金类收入' : '房租或押金类支出',
              item?.remark || item?.feeSubject?.subjectName || '',
              isRecv ? '收入' : '支出',
              flowMoneyCell(item?.lateMoney ?? f.lateAmount, amountVisible),
              flowMoneyCell(item?.amount ?? f.tradeAmount, amountVisible),
              isRecv ? settledAmount : '',
              !isRecv ? settledAmount : '',
              PAYMENT_METHOD_ZH[f.paymentMethodCode] || f.paymentMethodCode,
              f.wallet?.walletName || '',
              f.outTradeNo || '',
              detailRemarkCell(remark, f.remarkTenantName, item?.remark),
              fmtAudit(f.auditStatus, f.auditor?.displayName, '通过', '未审核'),
              fmtAudit(f.reviewStatus, f.reviewer?.displayName, '通过', '未复核'),
              cashierText,
              f.finalAuditStatus === 'APPROVED' ? '已终审' : '未终审',
              payoutNote,
            ]);
          }
        }
        return {
          filename: `流水账明细列表_${stamp}.xlsx`,
          buffer: buildQftExcelBuffer(QFT_FLOWS_ITEMS_HEADERS, rows, '第1页'),
        };
      }

      const candidates = flows.filter(f => f.tradeDirection === 'PAYABLE' && f.natureCode === 'NORMAL' &&
        !f.isReversed && !f.reversedFromFlowId && !f.allocations.length);
      const stageAmounts = new Map<string, number | string>();
      const canViewBill = tenant.isSuperManager ||
        (Array.isArray(tenant.authCodes) && tenant.authCodes.includes(AUTH_CODES.FINANCE_BILL_VIEW));
      for (let start = 0; start < candidates.length; start += stageFlowBatchSize) {
        const batch = candidates.slice(start, start + stageFlowBatchSize);
        const receipts = await stageReceiptsByFlow(tx, tenant.companyId, batch.map(f => f.id));
        // 只有无专用记录的流可回退到交易额；坏证、重证、失效或越界的原单一律遮票面。
        const recorded = batch.filter(f => receipts.has(f.id));
        for (const f of recorded) stageAmounts.set(f.id, REDACTED_MONEY);
        if (!canViewBill || !recorded.length) continue;

        const visible = await visibleStageFlowIds(tx, tenant, recorded.map(f => f.id));
        const authorized = recorded.flatMap(f => {
          const receipt = receipts.get(f.id);
          return receipt && visible.has(f.id) && this.financeService.resolveFinanceFlowAmountVisible(actor, f)
            ? [{ flow: f, billId: receipt.billId }] : [];
        });
        if (!authorized.length) continue;
        // 单 ID 唯一，已核验的同一原单只能对应一个店；续付只需读取一次票面。
        const billStores = new Map(authorized.map(({ flow, billId }) => [billId, flow.storeId]));
        const bills = await tx.financeBill.findMany({
          where: { companyId: tenant.companyId, AND: [buildFinanceBillScopeWhere(tenant)],
            OR: Array.from(billStores, ([id, storeId]) => ({ id, storeId })) },
          select: { id: true, storeId: true, receivableAmount: true, sourceType: true, tradeDirection: true,
            billTerm: true, salesmanMemberId: true, butlerMemberId: true,
            housing: flowRemarkBillSelect.housing, items: flowRemarkBillSelect.items },
        });
        const byId = new Map(bills.map(bill => [bill.id, bill]));
        for (const { flow, billId } of authorized) {
          const bill = byId.get(billId);
          if (bill && bill.storeId === flow.storeId) {
            stageAmounts.set(flow.id, flowMoneyCell(bill.receivableAmount, resolveFinanceBillAmountVisible(actor, tenant, bill)));
          }
        }
      }

      const rows: Array<Array<string | number>> = flows.map((f) => {
        const amountVisible = this.financeService.resolveFinanceFlowAmountVisible(actor, f);
        const isRecv = f.tradeDirection === 'RECEIVABLE';
        const firstBill = f.allocations[0]?.bill;
        const housing = firstBill?.housing;
        const tradeAmt = flowMoneyCell(f.tradeAmount, amountVisible);
        const cashierText =
          f.cashierStatus === 'APPROVED'
            ? isRecv
              ? '已收入'
              : '已支出'
            : isRecv
              ? '未收入'
              : '未支出';
        return [
          f.serialNumber,
          f.store.city?.cityName || '',
          f.store.storeName,
          '',
          housing?.community?.areaName || '',
          firstBill?.houseCodeSnapshot || firstBill?.room?.houseCode || housing?.houseCode || '',
          firstBill?.propertyAddressSnapshot || housing?.community?.communityName || '手工记账',
          housing?.building || '',
          housing?.unitName || '',
          housing?.doorNumber || '',
          firstBill?.room?.roomNumber || '',
          firstBill ? redactFinanceBillName(actor, tenant, firstBill) : '',
          firstBill
            ? formatBillSourceQft(firstBill.sourceType, firstBill.counterpartyType, firstBill.contract?.rentType)
            : '手动记账',
          fmtShanghaiDate(f.transactionAt),
          firstBill?.tradeDate ? fmtDate(firstBill.tradeDate) : fmtShanghaiDate(f.transactionAt),
          fmtDateTime(f.createdAt),
          f.auditor?.displayName || f.cashier?.displayName || '',
          isRecv ? '收入' : '支出',
          flowMoneyCell(f.lateAmount, amountVisible),
          stageAmounts.get(f.id) ?? flowMoneyCell(firstBill?.receivableAmount ?? f.tradeAmount, amountVisible),
          isRecv ? tradeAmt : '',
          !isRecv ? tradeAmt : '',
          PAYMENT_METHOD_ZH[f.paymentMethodCode] || f.paymentMethodCode,
          f.wallet?.walletName || '',
          f.outTradeNo || '',
          exportRemark(f) ?? '',
          fmtAudit(f.auditStatus, f.auditor?.displayName, '通过', '未审核'),
          fmtAudit(f.reviewStatus, f.reviewer?.displayName, '通过', '未复核'),
          cashierText,
          flowPayoutNote(f.entrustPayoutOrders, payoutVisible),
        ];
      });

      return {
        filename: `流水账汇总列表_${stamp}.xlsx`,
        buffer: buildQftExcelBuffer(QFT_FLOWS_SUMMARY_HEADERS, rows, '第1页'),
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async exportArrearsExcel(tenant: TenantContext, counterpartyType?: string): Promise<{ filename: string; buffer: Buffer }> {
    const report = await this.financeService.getArrearsReport(tenant, { counterpartyType });
    const headers = ['账单编号', '交易方向', '欠款人身份', '欠款人姓名', '物业地址', '应收付日', '逾期天数', '应收金额', '已结金额', '待结欠款', '状态'];
    const rows = report.items.map((b) => [
      b.billCode,
      b.tradeDirection === 'RECEIVABLE' ? '应收' : '应付',
      b.counterpartyType === 'LANDLORD' ? '房东' : b.counterpartyType === 'TENANT' ? '租客' : '其他',
      b.counterpartyName,
      b.propertyAddressSnapshot || '',
      String(b.tradeDate ?? ''),
      b.overdueDays ?? 0,
      /^-?\d+(\.\d+)?$/.test(b.receivableAmount) ? Number(b.receivableAmount) : b.receivableAmount,
      /^-?\d+(\.\d+)?$/.test(b.realAmount) ? Number(b.realAmount) : b.realAmount,
      /^-?\d+(\.\d+)?$/.test(b.debtAmount) ? Number(b.debtAmount) : b.debtAmount,
      b.billStatus ?? '',
    ]);
    const stamp = new Date().toISOString().slice(0, 10);
    return {
      filename: `欠款统计明细_${stamp}.xlsx`,
      buffer: buildQftExcelBuffer(headers, rows, '第1页'),
    };
  }

  async exportPlanExcel(tenant: TenantContext, hasHousing?: string): Promise<{ filename: string; buffer: Buffer }> {
    const plans = await this.financeService.getFinancePlan(tenant, hasHousing);
    const headers = ['账期月份', '计划应收', '已收金额', '待收余额', '计划应付', '已付金额', '待付余额', '计划净现金流', '账单笔数'];
    const rows = plans.map((m) => [
      m.month,
      Number(m.receivableTotal),
      Number(m.settledReceivable),
      Number(m.openReceivable),
      Number(m.payableTotal),
      Number(m.settledPayable),
      Number(m.openPayable),
      Number(m.netPlanned),
      m.billCount,
    ]);
    const stamp = new Date().toISOString().slice(0, 10);
    return {
      filename: `收支计划汇总_${stamp}.xlsx`,
      buffer: buildQftExcelBuffer(headers, rows, '第1页'),
    };
  }

  async exportPayoutsExcel(tenant: TenantContext, storeId?: string): Promise<{ filename: string; buffer: Buffer }> {
    const { items } = await this.financeService.listPayouts(tenant, { storeId }, 1, 3000);
    const headers = ['代付单号', '批次号', '收款人', '银行名称', '收款账号', '应代付金额', '平台服务费', '渠道手续费', '最终实付净额', '状态', '通道回执'];
    const rows = items.map((p) => [
      p.orderNo,
      p.batchNo || '',
      p.payeeName,
      p.bankName,
      p.bankAccountMasked,
      ...[p.shouldAmount, p.platformFee, p.channelFee, p.finalNetAmount].map(value => flowMoneyCell(value, value !== REDACTED_MONEY)),
      p.orderStatus,
      p.channelRetMsg || '',
    ]);
    const stamp = new Date().toISOString().slice(0, 10);
    return {
      filename: `代付清分报表_${stamp}.xlsx`,
      buffer: buildQftExcelBuffer(headers, rows, '第1页'),
    };
  }

  buildBillsImportTemplate(): { filename: string; buffer: Buffer } {
    const headers = [
      '房源编号',
      '业务类型',
      '交易人类型',
      '物业地址',
      '收付款人',
      '收付标记',
      '费用科目',
      '应收付日',
      '账单开始日期',
      '账单结束日期',
      '应收付金额',
      '是否已收付',
      '交易方式',
      '备注',
    ];
    const sample = [
      '',
      '其他',
      '其他',
      '示例未来公寓 3栋1单元601室',
      '示例：李租客（此行导入时将自动跳过）',
      '应收',
      '租金',
      new Date().toISOString().slice(0, 10),
      new Date().toISOString().slice(0, 10),
      new Date().toISOString().slice(0, 10),
      188.0,
      '未收付',
      '微信',
      '批量导入模板示例行',
    ];
    return {
      filename: '批量导入账单模板.xlsx',
      buffer: buildQftExcelBuffer(headers, [sample], '第1页'),
    };
  }

  async importBillsFromExcel(
    tenant: TenantContext,
    input: { fileName: string; dataBase64: string; expectedWorkContext?: WorkContextDto },
  ) {
    this.assertExpectedWorkContext(tenant, input.expectedWorkContext);
    const { rows } = parseUploadedExcelRows(input.dataBase64, 1000);
    const { subjects, rooms } = await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const [subjects, rooms] = await Promise.all([
        tx.feeSubject.findMany({ where: { isActive: true }, orderBy: { sortOrder: 'asc' } }),
        tx.room.findMany({
          where: buildPrimaryRoomOperationalScopeWhere(tenant),
          include: { housing: { include: { community: true } } },
        }),
      ]);
      return { subjects, rooms };
    });

    const fallbackSubject = subjects[0];
    if (!fallbackSubject) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '企业缺少费用科目字典');
    }

    const roomByCode = new Map(rooms.map((r) => [r.houseCode.trim().toUpperCase(), r]));
    const payMethodMap: Record<string, string> = {
      微信: 'wechat_pay',
      支付宝: 'alipay',
      银行: 'bank_transfer',
      银行卡: 'bank_transfer',
      银行渠道收付: 'bank_transfer',
      现金: 'cash',
      线上收款: 'online_collect',
    };

    const createdBillCodes: string[] = [];
    const errors: Array<{ rowNo: number; message: string }> = [];

    for (const { rowNo, values } of rows) {
      const partyName = (values['收付款人'] || values['交易人'] || '').trim();
      if (partyName.startsWith('示例：')) continue;
      if (!partyName) {
        errors.push({ rowNo, message: '缺少「收付款人」' });
        continue;
      }

      const amtStr = normalizeMoneyCell(values['应收付金额'] || values['金额']);
      if (!amtStr) {
        errors.push({ rowNo, message: '「应收付金额」必须为大于 0 的数字' });
        continue;
      }

      const tradeDate = normalizeExcelDateString(values['应收付日'] || values['应收付日期']);
      if (!tradeDate) {
        errors.push({ rowNo, message: '「应收付日」格式需为 YYYY-MM-DD' });
        continue;
      }

      const dirRaw = (values['收付标记'] || values['收支方向'] || '收').trim();
      const tradeDirection: 'RECEIVABLE' | 'PAYABLE' =
        dirRaw.includes('付') || dirRaw.includes('支') ? 'PAYABLE' : 'RECEIVABLE';

      const pTypeRaw = (values['交易人类型'] || '').trim();
      const counterpartyType = pTypeRaw.includes('房东') ? 'LANDLORD' : pTypeRaw.includes('其他') ? 'OTHER' : 'TENANT';

      const houseCode = (values['房源编号'] || '').trim().toUpperCase();
      const matchedRoom = houseCode ? roomByCode.get(houseCode) : undefined;
      const subjRaw = (values['费用科目'] || values['明细'] || '').trim().toLowerCase();
      const matchedSubject =
        subjects.find((s) => s.subjectName.toLowerCase() === subjRaw || s.subjectCode.toLowerCase() === subjRaw) ||
        subjects.find((s) => subjRaw && s.subjectName.toLowerCase().includes(subjRaw)) ||
        fallbackSubject;

      const settledRaw = (values['是否已收付'] || '').trim();
      const settleImmediately = settledRaw === '已收付' || settledRaw === '是' || settledRaw === '已结清';
      const payRaw = (values['交易方式'] || '').trim();
      const paymentMethodCode = payMethodMap[payRaw] || 'wechat_pay';

      try {
        const expectedStoreId =
          input.expectedWorkContext?.workScopeMode === 'STORE'
            ? (input.expectedWorkContext.currentWorkStoreId ?? undefined)
            : undefined;
        const created = await this.financeService.createBill(tenant, {
          storeId: matchedRoom?.storeId ?? expectedStoreId,
          housingId: matchedRoom?.housingId ?? null,
          roomId: matchedRoom?.id ?? null,
          tradeDirection,
          sourceType: 'MANUAL_ENTRY',
          counterpartyType,
          counterpartyName: partyName,
          propertyAddressSnapshot:
            (values['物业地址'] || '').trim() ||
            (matchedRoom ? `${matchedRoom.housing.community.communityName} ${matchedRoom.housing.doorNumber} ${matchedRoom.roomNumber}` : null),
          billPeriodStart: normalizeExcelDateString(values['账单开始日期']),
          billPeriodEnd: normalizeExcelDateString(values['账单结束日期']),
          tradeDate,
          settleImmediately,
          paymentMethodCode,
          items: [
            {
              feeSubjectId: matchedSubject.id,
              itemTradeDate: tradeDate,
              amount: amtStr,
              couponMoney: '0.00',
              earnestMoney: '0.00',
              discountMoney: '0.00',
              rentFreeMoney: '0.00',
              lateMoney: '0.00',
              costBearingParty: counterpartyType === 'LANDLORD' ? 'LANDLORD' : 'TENANT',
              remark: (values['备注'] || '').trim() || `Excel批量导入(${input.fileName})`,
            },
          ],
        });
        createdBillCodes.push(created.billCode);
      } catch (err) {
        errors.push({ rowNo, message: (err as Error).message });
      }
    }

    return {
      totalRows: createdBillCodes.length + errors.length,
      successCount: createdBillCodes.length,
      failedCount: errors.length,
      createdBillCodes,
      errors,
    };
  }

  buildFlowRemarksTemplate(): { filename: string; buffer: Buffer } {
    return {
      filename: '批量导入流水备注模板.xlsx',
      buffer: buildQftExcelBuffer(['财务流水号', '备注'], [['示例：LS-XXXX', '批量核对备注说明']], '第1页'),
    };
  }

  async importFlowRemarksFromExcel(
    tenant: TenantContext,
    input: { fileName: string; dataBase64: string; expectedWorkContext?: WorkContextDto },
  ) {
    this.assertExpectedWorkContext(tenant, input.expectedWorkContext);
    const { headers, rows } = parseUploadedExcelRows(input.dataBase64, 5000, ['备注'], flowAllocationNote);
    if (!headers.includes('财务流水号') || !headers.includes('备注')) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'Excel 表头必须包含「财务流水号」和「备注」两列',
      );
    }

    const missingSerials = new Set<string>();
    const errors: Array<{ rowNo: number; message: string }> = [];
    const isItemsReport = headers.some((h) => flowDetailOnlyHeaders.includes(h)) || rows.some((row) => row.comment !== undefined);
    let totalRows = 0;
    let updatedCount = 0;
    const rowsBySerial = new Map<string, ExcelRows>();
    for (const row of rows) {
      const serial = row.values['财务流水号'];
      if (!serial || serial.startsWith('示例：')) continue;
      const group = rowsBySerial.get(serial) ?? [];
      group.push(row);
      rowsBySerial.set(serial, group);
      totalRows += 1;
    }

    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const actor = await loadFinanceRedactionActor(tx, tenant);
      for await (const { serial, group, existing, stageBill } of scopedRemarkImportGroups(tx, tenant, rowsBySerial, isItemsReport)) {
        if (!existing) {
          missingSerials.add(serial);
          continue;
        }
        const nameVisible = canViewFlowRemarkName(actor, tenant, existing.allocations.map(({ bill }) => bill));
        const display = projectFlowRemark(existing, nameVisible) ?? '';
        const amountVisible = this.financeService.resolveFlowRemarkAmountVisible(actor, tenant, existing, stageBill);
        if (stageBill) {
          // 已核验的分期原流没有分摊，明细占位行与汇总、两列模板的原值都是 display。
          // 在同号比较前逐行还原回显，保留行号和批注供下游校验。
          const groupErrors = [];
          for (const { rowNo, values } of group) {
            try {
              values['备注'] = normalizeStageRemarkCell(values['备注'], display, amountVisible);
            } catch (err) {
              if (!(err instanceof DomainHttpException)) throw err;
              groupErrors.push({ rowNo, message: err.message });
            }
          }
          if (groupErrors.length) {
            errors.push(...groupErrors);
            continue;
          }
        }
        const changes = isItemsReport
          ? detailRemarkEdits(group, existing.allocations, display, existing.remarkTenantName)
          : { editedRows: group.filter(({ values }) => values['备注'] !== display) };
        if ('unassignedRow' in changes) {
          errors.push({ rowNo: changes.unassignedRow, message: `财务流水号「${serial}」无法确认明细行对应的分摊，本笔未导入；请重新导出流水明细` });
          continue;
        }
        const { editedRows } = changes;
        const [first] = editedRows;
        if (!first) continue;
        const cell = first.values['备注'];
        const conflict = editedRows.find(({ values }) => values['备注'] !== cell);
        if (conflict) {
          errors.push({ rowNo: conflict.rowNo, message: `财务流水号「${serial}」与第 ${first.rowNo} 行修改后的备注不一致，本笔未导入` });
          continue;
        }
        let edit;
        try {
          edit = importedFlowRemark(existing, nameVisible, cell, amountVisible);
        } catch (err) {
          if (!(err instanceof DomainHttpException)) throw err;
          for (const { rowNo } of editedRows) errors.push({ rowNo, message: err.message });
          continue;
        }
        if (!edit) continue;
        if (group.some(({ values }) => values['备注'] === display)) {
          const couldBeItemRemark = isItemsReport && existing.remarkTenantName === null &&
            existing.allocations.some(({ billItem }) => billItem.remark === cell);
          if (await couldUndoRemarkImport(tx, tenant.companyId, existing, nameVisible, cell, couldBeItemRemark)) {
            errors.push({ rowNo: first.rowNo, message: `财务流水号「${serial}」同时包含已导入的备注和可能的旧值，本笔未导入；如需修改，请将该流水各行备注填为同一值` });
            continue;
          }
        }
        const written = await tx.financeFlowRecord.updateMany({
          where: { id: existing.id, version: existing.version },
          data: { ...edit, version: { increment: 1 } },
        });
        if (!written.count) throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, '流水已更新，请重新导出');
        await appendAuditLog(tx, {
          companyId: tenant.companyId,
          entityType: 'FinanceFlowRecord',
          entityId: existing.id,
          actionCode: 'FLOW_REMARK_IMPORTED',
          actorMemberId: tenant.memberId,
          requestId: tenant.requestId,
          beforeState: { remark: existing.remark ?? null },
          afterState: { remark: edit.remark },
        });
        updatedCount += 1;
      }
    });

    return {
      totalRows,
      updatedCount,
      notFoundSerials: rows.map(({ values }) => values['财务流水号']).filter((serial) => missingSerials.has(serial)),
      errors: errors.sort((a, b) => a.rowNo - b.rowNo),
    };
  }

  buildPayoutsImportTemplate(): { filename: string; buffer: Buffer } {
    const headers = ['关联财务流水号', '商户钱包名称', '应代付金额', '平台服务费', '渠道手续费', '收款人姓名', '收款银行', '银行卡号'];
    const sample = ['示例：LS-XXXX', '默认商户子钱包', 1000.0, 5.0, 3.0, '赵房东', '中国工商银行', '6222021001112228888'];
    return {
      filename: '文件批量代付导入模板.xlsx',
      buffer: buildQftExcelBuffer(headers, [sample], '第1页'),
    };
  }

  async importPayoutsFromExcel(
    tenant: TenantContext,
    input: { fileName: string; dataBase64: string; expectedWorkContext?: WorkContextDto },
  ) {
    this.assertExpectedWorkContext(tenant, input.expectedWorkContext);
    const { rows } = parseUploadedExcelRows(input.dataBase64, 1000);
    const { flows, wallets } = await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const [fl, wl] = await Promise.all([
        tx.financeFlowRecord.findMany({
          where: { AND: [buildFinanceFlowScopeWhere(tenant), { isReversed: false }] },
        }),
        tx.paymentMerchantWallet.findMany({ where: { isActive: true } }),
      ]);
      return { flows: fl, wallets: wl };
    });

    const flowBySerial = new Map(flows.map((f) => [f.serialNumber, f]));
    const walletByName = new Map(wallets.map((w) => [w.walletName, w]));

    const createdPayoutIds: string[] = [];
    const errors: Array<{ rowNo: number; message: string }> = [];

    for (const { rowNo, values } of rows) {
      const serial = (values['关联财务流水号'] || '').trim();
      if (!serial || serial.startsWith('示例：')) continue;
      const flow = flowBySerial.get(serial);
      if (!flow) {
        errors.push({ rowNo, message: `未找到财务流水号「${serial}」` });
        continue;
      }
      const wallet = walletByName.get((values['商户钱包名称'] || '').trim()) || wallets[0];
      if (!wallet) {
        errors.push({ rowNo, message: '缺少可用的商户清分钱包' });
        continue;
      }

      const shouldAmount = normalizeMoneyCell(values['应代付金额']);
      const platformFee = toMoneyStr(toDecimal((values['平台服务费'] || '0').trim() || '0'));
      const channelFee = toMoneyStr(toDecimal((values['渠道手续费'] || '0').trim() || '0'));
      const payeeName = (values['收款人姓名'] || '').trim();
      const bankName = (values['收款银行'] || '').trim();
      const bankAccountNo = (values['银行卡号'] || '').trim();

      if (!shouldAmount || !payeeName || !bankName || bankAccountNo.length < 6) {
        errors.push({ rowNo, message: '代付金额、收款人、收款银行与银行卡号不能为空' });
        continue;
      }

      try {
        const order = await this.financeService.submitEntrustPayout(
          tenant,
          `excel-payout-${flow.id}-${rowNo}-${Date.now()}`,
          {
            financeFlowId: flow.id,
            walletId: wallet.id,
            storeId: flow.storeId,
            publicTag: 'PRIVATE_PERSON',
            shouldAmount,
            platformFee,
            channelFee,
            payeeName,
            bankAccountNo,
            bankName,
          },
        );
        createdPayoutIds.push(order.id);
      } catch (err) {
        errors.push({ rowNo, message: (err as Error).message });
      }
    }

    return {
      totalRows: createdPayoutIds.length + errors.length,
      successCount: createdPayoutIds.length,
      failedCount: errors.length,
      createdPayoutIds,
      errors,
    };
  }
}

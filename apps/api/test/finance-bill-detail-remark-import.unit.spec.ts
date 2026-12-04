import { AUTH_CODES, buildDefaultPositionCorePermissions } from '@mengine/contracts';
import { REDACTED_MONEY } from '@mengine/domain-rules';
import { describe, expect, it } from 'vitest';
import { DEFAULT_VISIBLE_RANGE } from '../src/common/auth.guards';
import { buildQftExcelBuffer } from '../src/common/excel.util';
import type { TenantPrismaService } from '../src/common/tenant-prisma.service';
import type { TenantContext } from '../src/common/tenant.context';
import { FinanceExcelService } from '../src/modules/finance/finance-excel.service';
import { FinanceService } from '../src/modules/finance/finance.service';

const prefix = '测试-勿用';
const fullWidth = `${prefix} 实收８０．５０元`;
const hidden = `${prefix} 实收${REDACTED_MONEY}元`;
const skipped = { totalRows: 1, updatedCount: 0, notFoundSerials: [], errors: [] };

function employee(viewTenantsDepositMoney: boolean): TenantContext {
  const memberId = `${prefix}-${viewTenantsDepositMoney ? '可见押金' : '不可见押金'}`;
  return {
    userId: memberId, memberId, positionId: memberId, displayName: memberId,
    companyId: `${prefix}-企业`, storeId: `${prefix}-门店`, cityId: `${prefix}-城市`, groupId: null,
    phoneMasked: '', requestId: `${prefix}-请求`, sessionId: `${prefix}-会话`,
    isSuperManager: false, dataRange: 'STORE', visibleRangePolicy: DEFAULT_VISIBLE_RANGE,
    authCodes: [AUTH_CODES.FINANCE_FLOW_VIEW, AUTH_CODES.FINANCE_BILL_VIEW],
    fieldMaskingConfig: { viewLeasePrice: true, viewTenantsDepositMoney },
  };
}

function cashReceipt(subjectName: string, remark = fullWidth) {
  const date = new Date('2035-06-15');
  const item = {
    id: `${subjectName}-明细`, feeSubject: { subjectName }, level2Code: 'other', tradeDirection: 'RECEIVABLE',
    itemTradeDate: date, amount: '80.50', realAmount: '80.50', remark,
    couponMoney: '0', earnestMoney: '0', discountMoney: '0', rentFreeMoney: '0', lateMoney: '0',
  };
  const bill = {
    id: `${subjectName}-账单`, tradeDirection: 'RECEIVABLE', sourceType: 'MANUAL_ENTRY', tradeDate: date,
    counterpartyType: 'TENANT', counterpartyName: `${prefix}-租客`, housing: null, room: null,
    items: [item], collectionRecords: [], receivableAmount: '80.50', realAmount: '80.50', debtAmount: '0',
    serviceFeeAmount: '0', lateFeeAmount: '0',
  };
  const allocation = { bill, billItem: item, billItemId: item.id, allocatedAmount: '80.50' };
  const flow = {
    id: `${prefix}-流水`, serialNumber: `${prefix}-流水号`, tradeDirection: 'RECEIVABLE',
    paymentMethodCode: 'cash', transactionAt: date, tradeAmount: '80.50', version: 3,
    companyServiceFee: '0', tenantServiceFee: '0', payeeServiceFee: '0',
    allocations: [allocation], remark, remarkTenantName: null, remarkTemplate: null,
  };
  const tx = {
    businessRuleConfig: { findFirst: async () => null },
    positionRole: { findFirst: async () => ({ corePermissions: buildDefaultPositionCorePermissions(true) }) },
    financeBill: { findFirst: async () => ({ ...bill, flowAllocations: [{ ...allocation, flow }] }) },
    financeFlowRecord: {
      findFirst: async () => flow, findMany: async () => [flow], count: async () => 1,
      updateMany: async ({ data }: { data: { remark: string; version: { increment: number } } }) => {
        flow.remark = data.remark;
        flow.version += data.version.increment;
        return { count: 1 };
      },
    },
    financialAuditLog: { create: async () => ({}) },
  };
  const prisma = {
    withTenant: (_: string, run: (client: typeof tx) => unknown) => run(tx),
  } as unknown as TenantPrismaService;
  const finance = new FinanceService(prisma);
  const excel = new FinanceExcelService(prisma, finance);
  return {
    flow,
    detail: async (user: TenantContext) => (await finance.getBillDetail(user, bill.id)).flows[0],
    list: async (user: TenantContext) => (await finance.listFlows(user, {})).items[0],
    importCell: (user: TenantContext, serial: string, cell: string) => excel.importFlowRemarksFromExcel(user, {
      fileName: `${prefix}-备注.xlsx`,
      dataBase64: buildQftExcelBuffer(['财务流水号', '备注'], [[serial, cell]]).toString('base64'),
    }),
  };
}

describe('账单详情 → Excel 导入同笔流水备注', () => {
  const restricted = employee(false);
  const allowed = employee(true);
  const deposit = `${prefix}-租客交押金`;

  it.each([fullWidth, `${prefix} 实收80.50元`])('可见收入、不可见押金：原样导回详情所见的 %s，原文和版本不变', async (original) => {
    const receipt = cashReceipt(deposit, original);
    const row = await receipt.detail(restricted);
    expect(row.remark).toBe(hidden);
    expect((await receipt.list(restricted)).tradeAmount).toBe('80.50');
    const result = await receipt.importCell(restricted, row.serialNumber, row.remark!);
    expect(receipt.flow).toMatchObject({ remark: original, version: 3 });
    expect(result).toEqual(skipped);
  });

  it('全角占位原样跳过；两种占位后追加文字均报原有冲突', async () => {
    const receipt = cashReceipt(deposit);
    const row = await receipt.detail(restricted);
    expect(row.remark).toBe(hidden);
    const wide = row.remark!.replace(REDACTED_MONEY, '＊＊＊');
    expect(await receipt.importCell(restricted, row.serialNumber, wide)).toEqual(skipped);
    for (const displayed of [row.remark, wide]) {
      expect(await receipt.importCell(restricted, row.serialNumber, `${displayed} 已核对`)).toEqual({
        ...skipped, errors: [{ rowNo: 2, message: '备注含脱敏金额，请由可查看该方向金额的员工修改' }],
      });
    }
    expect(receipt.flow).toMatchObject({ remark: fullWidth, version: 3 });
  });

  it.each([
    [allowed, deposit],
    [restricted, `${prefix}-租客交房租`],
  ] as const)('有对应金额权：$1 的详情原文可见、导入修改一次', async (user, subject) => {
    const receipt = cashReceipt(subject);
    const row = await receipt.detail(user);
    expect(row.remark).toBe(fullWidth);
    const edited = `${row.remark} 已核对`;
    expect(await receipt.importCell(user, row.serialNumber, edited)).toEqual({ ...skipped, updatedCount: 1 });
    expect(receipt.flow).toMatchObject({ remark: edited, version: 4 });
  });

  it('三页签共用的流水列表与账单详情遮蔽相同，收入金额仍可见', async () => {
    const receipt = cashReceipt(deposit);
    const row = await receipt.list(restricted);
    expect(row.tradeAmount).toBe('80.50');
    expect(row.remark).toBe(hidden);
    expect(row.itemDetails[0]).toMatchObject({ remark: hidden, allocatedAmount: '80.50' });
  });

  it('同笔流水还关联了押金账单：从普通账单的详情复制也保留原文', async () => {
    const receipt = cashReceipt(`${prefix}-房租`);
    receipt.flow.allocations.push(...cashReceipt(deposit).flow.allocations);
    receipt.flow.tradeAmount = '161.00';
    const row = await receipt.detail(restricted);
    expect(row.remark).toBe(hidden);
    expect(await receipt.importCell(restricted, row.serialNumber, row.remark!)).toEqual(skipped);
    expect(receipt.flow).toMatchObject({ remark: fullWidth, version: 3 });
  });
});

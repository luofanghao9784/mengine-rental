import { AUTH_CODES, buildDefaultPositionCorePermissions } from '@mengine/contracts';
import { REDACTED_MONEY } from '@mengine/domain-rules';
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { DEFAULT_VISIBLE_RANGE } from '../src/common/auth.guards';
import type { TenantContext } from '../src/common/tenant.context';
import type { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { FinanceExcelService } from '../src/modules/finance/finance-excel.service';
import { FinanceService, type FinanceFlowListFilters } from '../src/modules/finance/finance.service';

const staff: TenantContext = {
  memberId: '测试-勿用-员工', displayName: '测试-勿用-员工', userId: '测试-勿用-用户',
  positionId: '测试-勿用-岗位', companyId: '测试-勿用-公司', storeId: '测试-勿用-门店',
  cityId: '测试-勿用-城市', sessionId: '测试-勿用-会话', requestId: '测试-勿用-请求',
  groupId: null, phoneMasked: '', dataRange: 'STORE', visibleRangePolicy: DEFAULT_VISIBLE_RANGE,
  authCodes: [AUTH_CODES.FINANCE_FLOW_VIEW], isSuperManager: false, fieldMaskingConfig: {},
};
const store = { storeName: staff.storeId };
const bill = {
  tradeDirection: 'PAYABLE', receivableAmount: '105.75', counterpartyType: 'LANDLORD',
  counterpartyName: '测试-勿用-房东', sourceType: 'CONTRACT_CYCLE',
};
const orderNo = '测试-勿用-代付单';
const pendingPayment = {
  serialNumber: '测试-勿用-待出纳付款', tradeDirection: 'PAYABLE', store, cashierStatus: 'PENDING',
  natureCode: 'NORMAL', lateAmount: '3.75', tradeAmount: '80.50', remarkTenantName: null,
  allocations: [
    { bill, billItem: { tradeDirection: 'PAYABLE', amount: '110.75', lateMoney: '3.75' }, allocatedAmount: '85.50' },
    { bill, billItem: { tradeDirection: 'RECEIVABLE', amount: '5.00', lateMoney: '0' }, allocatedAmount: '5.00' },
  ],
  entrustPayoutOrders: [{ orderNo, finalNetAmount: '79.25' }],
};
const reversal = {
  serialNumber: '测试-勿用-收入冲正', tradeDirection: 'RECEIVABLE', store, cashierStatus: 'APPROVED',
  natureCode: 'REVERSAL', lateAmount: '0', tradeAmount: '29.85', remarkTenantName: null,
  allocations: [], entrustPayoutOrders: [],
};

async function exportMoneyCells(
  viewMode: 'summary' | 'items', filters: FinanceFlowListFilters, flows: Array<typeof pendingPayment | typeof reversal>,
  fieldMaskingConfig: TenantContext['fieldMaskingConfig'],
) {
  const tx = {
    businessRuleConfig: { findFirst: () => null },
    positionRole: { findFirst: () => ({ corePermissions: buildDefaultPositionCorePermissions(true) }) },
    financeFlowRecord: { findMany: () => flows },
  };
  const prisma = {
    withTenant: (_companyId: string, read: (client: typeof tx) => unknown) => read(tx),
  } as unknown as TenantPrismaService;
  const service = new FinanceExcelService(prisma, new FinanceService(prisma));
  const { buffer } = await service.exportFlowsExcel({ ...staff, fieldMaskingConfig }, { ...filters, viewMode });
  const workbook = XLSX.read(buffer, { type: 'buffer' });
  const [headers, ...rows] = XLSX.utils.sheet_to_json<Array<string | number>>(workbook.Sheets['第1页'], { header: 1 });
  const start = viewMode === 'summary' ? 18 : 23;
  expect(headers.length).toBe(viewMode === 'summary' ? 30 : 36);
  expect(headers.slice(start, start + 4)).toEqual(['逾期费', '应收付金额', '实收金额', '实付金额']);
  expect(headers.at(-1)).toBe('代付摘要');
  return rows.map((row) => [row[0], ...row.slice(start, start + 4), row.at(-1)]);
}

describe.each(['summary', 'items'] as const)('#291 流水 Excel 金额权限（%s）', (viewMode) => {
  const hidden = REDACTED_MONEY;
  const payment = pendingPayment.serialNumber;
  const receipt = reversal.serialNumber;
  const visibleNote = `${orderNo}(¥79.25)`;
  const hiddenNote = `${orderNo}(¥${hidden})`;
  const visiblePayment = viewMode === 'summary'
    ? [[payment, 3.75, 105.75, '', 80.5, visibleNote]]
    : [[payment, 3.75, 110.75, '', 85.5, visibleNote], [payment, 0, 5, '', -5, visibleNote]];
  const hiddenPayment = Array.from({ length: visiblePayment.length }, () => [payment, hidden, hidden, '', hidden, hiddenNote]);
  const visibleReceipt = [receipt, 0, 29.85, 29.85, '', ''];
  const hiddenReceipt = [receipt, hidden, hidden, hidden, '', ''];

  it('流水账：同一文件内逐笔判定，单独授权收入或支出仅能看对应方向', async () => {
    const flows = [pendingPayment, reversal];
    expect(await exportMoneyCells(viewMode, {}, flows, { viewLeasePrice: true }))
      .toEqual([...hiddenPayment, visibleReceipt]);
    expect(await exportMoneyCells(viewMode, {}, flows, { viewHouseJoePrice: true }))
      .toEqual([...visiblePayment, hiddenReceipt]);
  });

  it('冲红：无分摊的冲正单按流水金额导出，有收入金额权限才可见', async () => {
    const filters = { natureCode: 'REVERSAL' };
    expect(await exportMoneyCells(viewMode, filters, [reversal], {})).toEqual([hiddenReceipt]);
    expect(await exportMoneyCells(viewMode, filters, [reversal], { viewLeasePrice: true })).toEqual([visibleReceipt]);
  });

  it('未出纳：有支出金额权限才可见账单、正负分摊及代付净额', async () => {
    const filters = { natureCode: 'NORMAL', cashierStatus: 'PENDING' };
    expect(await exportMoneyCells(viewMode, filters, [pendingPayment], {})).toEqual(hiddenPayment);
    expect(await exportMoneyCells(viewMode, filters, [pendingPayment], { viewHouseJoePrice: true })).toEqual(visiblePayment);
  });
});

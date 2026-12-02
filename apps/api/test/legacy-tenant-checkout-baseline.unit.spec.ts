import { expect, it, vi } from 'vitest';
import { calculateCheckoutPreview } from '@mengine/domain-rules';
import {
  assertLegacyTenantCheckoutBaseline,
  computeCheckoutDebtSum,
  legacyTenantCheckoutBillLineKeys,
} from '../src/modules/contract/checkout-finalizer';

// 结算器同时依赖 v2 的数据库入口；本组只测试旧版基线和金额纯函数。
vi.mock('../src/modules/contract/tenant-checkout-runtime', () => ({
  createTenantV2CheckoutSettlementBill: vi.fn(),
  resolveTenantV2CheckoutSettlement: vi.fn(),
}));

const bill = { id: '测试-勿用 租金账单', version: 1, tradeDirection: 'RECEIVABLE', debtAmount: '100.00' };
const contractId = '测试-勿用 旧版租客合同';
const date = '2034-01-01';

function preview(bills: typeof bill[], actualCheckoutDate = date) {
  return calculateCheckoutPreview({
    depositMoney: '95.00',
    monthlyRent: '100.00',
    contractStart: date,
    actualCheckoutDate,
    unpaidBillDebtSum: computeCheckoutDebtSum(bills, 'TENANT_RECEIVABLE'),
  });
}

it('基线忽略账单返回顺序和不计入旧版租客欠款的应付账单', () => {
  const second = { ...bill, id: '测试-勿用 水费账单', debtAmount: '10.00' };
  const payable = { ...bill, id: '测试-勿用 应付账单', tradeDirection: 'PAYABLE', debtAmount: '5.00' };
  const trial = legacyTenantCheckoutBillLineKeys(contractId, date, [bill, second], preview([bill, second]));
  const unchanged = [payable, second, bill];
  expect(trial).toMatch(/^[0-9a-f]{64}$/);
  const current = legacyTenantCheckoutBillLineKeys(contractId, date, unchanged, preview(unchanged));
  expect(current).toBe(trial);
  expect(() => assertLegacyTenantCheckoutBaseline(trial, current)).not.toThrow();
});

it.each([
  { change: '批券或部分核销', bills: [{ ...bill, debtAmount: '90.00' }] },
  { change: '全额核销或作废', bills: [] },
  { change: '新增账单', bills: [bill, { ...bill, id: '测试-勿用 新账单', debtAmount: '10.00' }] },
  { change: '等额替换账单', bills: [{ ...bill, id: '测试-勿用 等额新账单' }] },
  { change: '欠款不变但账单版本更新', bills: [{ ...bill, version: 2 }] },
])('$change 后须重新试算', ({ bills }) => {
  const trial = legacyTenantCheckoutBillLineKeys(contractId, date, [bill], preview([bill]));
  const fresh = legacyTenantCheckoutBillLineKeys(contractId, date, bills, preview(bills));
  expect(() => assertLegacyTenantCheckoutBaseline(trial, fresh)).toThrow('请重新试算');
  expect(() => assertLegacyTenantCheckoutBaseline(fresh, fresh)).not.toThrow();
});

it('没有欠款行时仍绑定退房日期；旧 API 请求可以不带基线', () => {
  const trial = legacyTenantCheckoutBillLineKeys(contractId, date, [], preview([]));
  const later = '2034-01-31';
  expect(preview([], later)).toEqual(preview([]));
  const current = legacyTenantCheckoutBillLineKeys(contractId, later, [], preview([], later));
  expect(() => assertLegacyTenantCheckoutBaseline(trial, current)).toThrow('请重新试算');
  expect(() => assertLegacyTenantCheckoutBaseline(undefined, current)).not.toThrow();
});

it('批准退房时，等额换单或缺少审批基线也须驳回后重新试算', () => {
  const frozen = legacyTenantCheckoutBillLineKeys(contractId, date, [bill], preview([bill]));
  const bills = [{ ...bill, id: '测试-勿用 审批期间等额新账单' }];
  expect(preview(bills)).toEqual(preview([bill]));
  const current = legacyTenantCheckoutBillLineKeys(contractId, date, bills, preview(bills));
  expect(() => assertLegacyTenantCheckoutBaseline(frozen, current, 'approve')).toThrow('须先驳回原审批');
  expect(() => assertLegacyTenantCheckoutBaseline(null, current, 'approve')).toThrow('请重新试算');
  expect(() => assertLegacyTenantCheckoutBaseline(frozen, frozen, 'approve')).not.toThrow();
});

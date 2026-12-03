import { describe, expect, it } from 'vitest';
import {
  TENANT_CHECKOUT_FUTURE_REFUND,
  calculateTenantCheckoutSettlement,
  hasStaleTenantCheckoutLineKeys,
} from '../../../packages/domain-rules/src/tenant-checkout-settlement';
import { tenantV2CheckoutRefundBaseline } from '../src/modules/contract/tenant-checkout-runtime';

const current = calculateTenantCheckoutSettlement({
  depositHeld: '200.00',
  unpaidDebt: '25.00',
  proratedRent: {
    collectedAmount: '300.00',
    periodStart: '2026-11-01',
    periodEnd: '2026-11-30',
    checkoutDate: '2026-11-15',
  },
  propertyMgmt: {
    collectedAmount: '60.00',
    periodStart: '2026-11-01',
    periodEnd: '2026-11-30',
    checkoutDate: '2026-11-15',
  },
  prepaidElectricity: { quantity: '10.00', unitPrice: '0.60', checkoutDate: '2026-11-15' },
  penaltyAmount: '20.00',
  energyDeductTotal: '10.00',
});

describe('v2 退房提交行 key 校验', () => {
  it.each([
    ['deposit', 'refundLines'],
    ['remaining_rent', 'refundLines'],
    ['remaining_property_mgmt', 'refundLines'],
    ['prepaid_electricity', 'refundLines'],
    ['unpaid_debt', 'deductLines'],
    ['penalty', 'deductLines'],
    ['energy', 'deductLines'],
  ] as const)('%s 仅在仍存在时允许手改，包括改为零元', (key, side) => {
    const row = current[side].find((line) => line.key === key)!;
    const overrides = [{ ...row, amount: '0.00', manuallyEdited: true }];
    expect(hasStaleTenantCheckoutLineKeys(overrides, current[side])).toBe(false);
    expect(hasStaleTenantCheckoutLineKeys(overrides, current[side].filter((line) => line.key !== key))).toBe(true);
  });

  it('同一个系统 key 放到另一侧仍冲突', () => {
    const deposit = current.refundLines.find((line) => line.key === 'deposit')!;
    expect(hasStaleTenantCheckoutLineKeys([{ ...deposit, manuallyEdited: true }], current.deductLines)).toBe(true);
  });

  it('允许省略默认行、空侧和已有的人工新增行', () => {
    expect(hasStaleTenantCheckoutLineKeys(undefined, current.refundLines)).toBe(false);
    expect(hasStaleTenantCheckoutLineKeys([], current.refundLines)).toBe(false);
    expect(hasStaleTenantCheckoutLineKeys([
      { key: 'custom-deduct-1', feeName: '测试-勿用 新增扣款', manuallyEdited: true },
      { key: 'extra-deduct-0', feeName: '测试-勿用 调整扣款' },
      { feeName: '测试-勿用 无 key 扣款' },
      { key: '', feeName: '测试-勿用 空 key 扣款' },
    ], current.deductLines)).toBe(false);
  });

  it('未来账期退款手改后不能匹配同 key 的人工调整；人工调整本身不受系统行限制', () => {
    const future = calculateTenantCheckoutSettlement({
      depositHeld: '0.00',
      unpaidDebt: '0.00',
      extraRefundLines: [{
        ...TENANT_CHECKOUT_FUTURE_REFUND,
        amount: '300.00',
        periodLabel: null,
      }],
    });
    const adjustment = calculateTenantCheckoutSettlement({
      depositHeld: '0.00',
      unpaidDebt: '0.00',
      extraRefundLines: [{
        feeName: '测试-勿用 调整退款',
        comment: '测试-勿用 调整退款',
        amount: '15.00',
        periodLabel: null,
      }],
    });
    const [line] = future.refundLines;
    expect(line.key).toBe(adjustment.refundLines[0].key);
    const overrides = [{ ...line, amount: '100.00', manuallyEdited: true, comment: `${line.comment}（手改）` }];
    expect(hasStaleTenantCheckoutLineKeys(overrides, future.refundLines)).toBe(false);
    expect(hasStaleTenantCheckoutLineKeys(overrides, adjustment.refundLines)).toBe(true);
    expect(hasStaleTenantCheckoutLineKeys(adjustment.refundLines, future.refundLines)).toBe(false);
  });
});

describe('#252 v2 退房审批退款基线', () => {
  const baseline = (lines: typeof current.refundLines) =>
    tenantV2CheckoutRefundBaseline('测试-勿用 租客合同', '2026-11-15', lines);

  it.each(['deposit', 'remaining_rent', 'remaining_property_mgmt'])('同一系统行 %s 的应退金额变化也改变基线', (key) => {
    const changed = current.refundLines.map((line) => line.key === key ? { ...line, amount: '999.99' } : line);
    expect(baseline(changed)).not.toBe(baseline(current.refundLines));
  });

  it('未来账期首次实收及已存在实收继续增加均改变基线', () => {
    const future = (amount: string) => calculateTenantCheckoutSettlement({
      depositHeld: '0.00',
      unpaidDebt: '0.00',
      extraRefundLines: [{ ...TENANT_CHECKOUT_FUTURE_REFUND, amount, periodLabel: null }],
    }).refundLines;
    expect(baseline(future('100.00'))).not.toBe(baseline([]));
    expect(baseline(future('100.00'))).not.toBe(baseline(future('40.00')));
  });

  it('行顺序和非账单退款金额不影响基线', () => {
    const reordered = [...current.refundLines].reverse().map((line) =>
      line.key === 'prepaid_electricity' ? { ...line, amount: '0.01' } : line,
    );
    expect(baseline(reordered)).toBe(baseline(current.refundLines));
  });
});

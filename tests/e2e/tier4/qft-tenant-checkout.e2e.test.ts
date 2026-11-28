import { describe, expect, it } from 'vitest';
import { calculateTenantCheckoutSettlement } from '../../../packages/domain-rules/src/tenant-checkout-settlement';

/**
 * 端到端金额断言在 CI Postgres 用例中覆盖；此处锁定手算合计，防止回归。
 */
describe('租客退房 E2E 手算锚点', () => {
  it('正常退房合计 -2289.96', () => {
    const settlement = calculateTenantCheckoutSettlement({
      depositHeld: '600.00',
      proratedRent: {
        collectedAmount: '1500.00',
        periodStart: '2026-11-27',
        periodEnd: '2027-02-26',
        checkoutDate: '2026-11-27',
      },
      propertyMgmt: {
        collectedAmount: '160.00',
        periodStart: '2026-11-27',
        periodEnd: '2027-02-26',
        checkoutDate: '2026-11-27',
      },
      prepaidElectricity: { quantity: '80.00', unitPrice: '0.60', checkoutDate: '2026-11-27' },
      unpaidDebt: '0.00',
    });
    expect(settlement.settlementDisplayTotal).toBe('-2289.96');
  });
});
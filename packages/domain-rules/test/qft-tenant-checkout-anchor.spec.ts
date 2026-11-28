import { describe, expect, it } from 'vitest';
import { calculateTenantCheckoutSettlement } from '../src/tenant-checkout-settlement';

/** 手算合计锚点；真合同 Postgres 流程见 apps/api/test/tenant-checkout-settlement.spec.ts */
describe('租客退房结算手算锚点（非浏览器 E2E）', () => {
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
import { describe, expect, it } from 'vitest';
import { AUTH_CODES, buildDefaultCompanyCoreFieldConfig, buildDefaultPositionCorePermissions } from '@mengine/contracts';
import { calculateTenantCheckoutSettlement, REDACTED_MONEY, redactSettlementCommentNumbers } from '@mengine/domain-rules';
import { redactTenantCheckoutSettlementForActor } from '../src/modules/contract/tenant-checkout-runtime';

describe('租客退房结算 API 脱敏与注释', () => {
  const settlement = calculateTenantCheckoutSettlement({
    depositHeld: '600.00',
    proratedRent: {
      collectedAmount: '1500.00',
      periodStart: '2026-11-27',
      periodEnd: '2027-02-26',
      checkoutDate: '2026-11-27',
    },
    unpaidDebt: '0.00',
    prepaidElectricity: { quantity: '80.00', unitPrice: '0.60', checkoutDate: '2026-11-27' },
  });

  it('R6-注释内金额数字一并遮蔽', () => {
    const sample = settlement.refundLines[0]?.comment ?? '';
    expect(redactSettlementCommentNumbers(sample)).not.toMatch(/\d/);
  });

  it('R6-无金额权限时结算行与合计为***', () => {
    const redacted = redactTenantCheckoutSettlementForActor({
      actor: {
        isSuperManager: false,
        fieldFlags: { viewLeasePrice: false, viewTenantsDepositMoney: false },
        companyCoreConfig: buildDefaultCompanyCoreFieldConfig(),
        positionCorePerms: buildDefaultPositionCorePermissions(false),
      },
      businessType: 'WHOLE',
      settlement,
    });
    expect(redacted.refundTotal).toBe(REDACTED_MONEY);
    expect(redacted.settlementDisplayTotal).toBe(REDACTED_MONEY);
    expect(redacted.moneyVisible).toBe(false);
    expect(redacted.refundLines.every((l) => l.amount === REDACTED_MONEY)).toBe(true);
  });

  it('金额核对1-展示合计', () => {
    expect(settlement.settlementDisplayTotal).toBe('-2289.96');
    expect(settlement.netRefundOrCollect).toBe('2289.96');
  });
});

describe('权限码回归', () => {
  it('退房权限码仍存在', () => {
    expect(AUTH_CODES.CONTRACT_TREATY_CHECKOUT).toBe('contract:treaty:checkout');
  });
});
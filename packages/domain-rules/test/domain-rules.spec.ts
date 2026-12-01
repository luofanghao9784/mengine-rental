import { describe, expect, it } from 'vitest';
import {
  buildRoomDataScopeWhere,
  calculateCheckoutPreview,
  computeAndValidateFourStagePayout,
  decryptPii,
  encryptPii,
  applyQftCashierAutoFinalSkip,
  computeQftFinanceBalanceSummary,
  computeNetAfterTechnologyServiceFee,
  computeTechnologyServiceFee,
  evaluateFlowAuditTransition,
  evaluateRoomAvailableActions,
  generateContractRentStages,
  hashPassword,
  hmacBlindIndex,
  isInPowerProtectionWindow,
  maskBankAccount,
  maskPhone,
  projectRoomWithFieldMasking,
  resolveEffectiveRules,
  verifyPassword,
} from '../src';

describe('@mengine/domain-rules', () => {
  it('enforces exact 4-stage net payout decomposition conservation law', () => {
    const valid = computeAndValidateFourStagePayout('5000.00', '125.50', '15.00');
    expect(valid).toEqual({
      shouldAmount: '5000.00',
      platformFee: '125.50',
      channelFee: '15.00',
      finalNetAmount: '4859.50',
    });

    expect(() => computeAndValidateFourStagePayout('100.00', '80.00', '30.00')).toThrow(
      /Invalid 4-stage payout decomposition/,
    );
    expect(() => computeAndValidateFourStagePayout('-10.00', '0.00', '0.00')).toThrow(/non-negative/);
  });

  it('encrypts/decrypts PII via AES-256-GCM, verifies scrypt password, and computes consistent HMAC blind index', () => {
    const hash = hashPassword('DemoPass123!');
    expect(verifyPassword('DemoPass123!', hash)).toBe(true);
    expect(verifyPassword('WrongPass!', hash)).toBe(false);

    const enc = encryptPii('13800001234');
    expect(enc.startsWith('v1:')).toBe(true);
    expect(decryptPii(enc)).toBe('13800001234');
    expect(hmacBlindIndex(' 13800001234 ')).toBe(hmacBlindIndex('13800001234'));
    expect(maskPhone('13800001234')).toBe('138****1234');
    expect(maskBankAccount('6222021001112223334')).toBe('**** **** **** 3334');
  });

  it('resolves 4-tier rule inheritance (ROOM > COMMUNITY > STORE > COMPANY) with source provenance', () => {
    const resolved = resolveEffectiveRules(
      [
        {
          scopeType: 'COMPANY',
          scopeId: 'c1',
          businessType: 'WHOLE',
          ruleKey: 'rental_defaults:WHOLE',
          rulePayload: { tenantsAdvanceDays: 15, defaultDepositMonths: 1, burnHouseWarnDays: 30 },
        },
        {
          scopeType: 'STORE',
          scopeId: 's1',
          businessType: 'WHOLE',
          ruleKey: 'rental_defaults:WHOLE',
          rulePayload: { tenantsAdvanceDays: 10 },
        },
        {
          scopeType: 'ROOM',
          scopeId: 'r1',
          businessType: 'WHOLE',
          ruleKey: 'rental_defaults:WHOLE',
          rulePayload: { burnHouseWarnDays: 14 },
        },
      ],
      { companyId: 'c1', storeId: 's1', roomId: 'r1', businessType: 'WHOLE' },
    );

    expect(resolved).toHaveLength(1);
    expect(resolved[0].sourceScope).toBe('ROOM');
    expect(resolved[0].effectiveValue).toEqual({
      tenantsAdvanceDays: 10,
      defaultDepositMonths: 1,
      burnHouseWarnDays: 14,
    });
    expect(resolved[0].keySources).toEqual({
      tenantsAdvanceDays: 'STORE',
      defaultDepositMonths: 'COMPANY',
      burnHouseWarnDays: 'ROOM',
    });
  });

  it('门店审核开关覆盖小区与公司，同一规则的其它键继续继承', () => {
    const entries = (['STORE', 'COMPANY', 'COMMUNITY'] as const).map((scopeType) => ({
      scopeType, scopeId: scopeType, businessType: null, ruleKey: 'contract_gates',
      rulePayload: { repairCreditPost: scopeType !== 'STORE', ...(scopeType === 'COMMUNITY' ? { repairPreAudit: true } : {}) },
    }));
    const [rule] = resolveEffectiveRules(entries, {
      ruleDomain: 'AUDIT_GATE', companyId: 'COMPANY', communityId: 'COMMUNITY', storeId: 'STORE',
    });
    expect(rule.effectiveValue).toEqual({ repairCreditPost: false, repairPreAudit: true });
    expect(rule.keySources).toEqual({ repairCreditPost: 'STORE', repairPreAudit: 'COMMUNITY' });
    expect(rule.sourceScope).toBe('STORE');
  });

  it('compiles 16-flag VisibleRangePolicy and strips unauthorized server fields cleanly', () => {
    const ctx = {
      memberId: 'm1',
      storeId: 's1',
      groupId: 'g1',
      isSuperManager: false,
      dataRange: 'STORE' as const,
      authCodes: ['lease:housing:view', 'lease:room:state_change'],
      fieldMaskingConfig: {
        viewHouseJoePrice: false,
        viewTenantsPhone: false,
        viewTenantsName: false,
      },
      visibleRangePolicy: {
        viewRefineDataMode: 2 as const,
        canSeeStoreGroupIds: [],
        canSeeOtherDepositStatus: false,
        canSeeOtherTreatCheckOut: false,
        canSeeOtherTreatBarter: true,
        canSeeOtherTreatSublease: true,
        canSeeRoomIsFreeze: false,
        otherStoreGroupIds: [],
        otherStoreNotRented: true,
        otherStoreOneselfDepositStatus: false,
        otherStoreOneselfAlreadyRented: false,
        otherStoreOneselfAlreadyRecv: false,
        otherStoreOtherTreatCheckOut: false,
        otherStoreOtherTreatBarter: false,
        otherStoreOtherTreatSublease: false,
        otherStoreRoomIsFreeze: false,
      },
    };

    const where = buildRoomDataScopeWhere(ctx);
    expect(JSON.stringify(where)).toContain('isFrozen');
    expect(JSON.stringify(where)).toContain('RESERVED');

    const projected = projectRoomWithFieldMasking(
      {
        id: 'r1',
        housingId: 'h1',
        storeId: 's1',
        businessType: 'JOINT',
        houseCode: 'H-001',
        roomNumber: 'A',
        leaseState: 'LEASED',
        isDirty: false,
        isConfiguring: false,
        isFrozen: false,
        treatCheckOut: false,
        treatSublease: false,
        treatBarter: false,
        pricingAmount: '2500.00',
        lowPriceAmount: '2300.00',
        ownerFloorPrice: '1900.00',
        vacantDays: 0,
        version: 1,
        activeTenantName: '张示例',
        activeTenantPhoneMasked: '13900001111',
      },
      ctx,
    );

    expect(projected.ownerFloorPrice).toBeNull();
    expect(projected.activeTenantNameMasked).toBe('张**');
    expect(projected.activeTenantPhoneMasked).toBe('139****1111');
    expect(projected._fieldPermissions.viewHouseJoePrice).toBe(false);
    expect(projected.availableActions).toContain('dirty_room');
    expect(projected.roomTypeName).toBeNull();
    expect(projected.insideAreaSqm).toBeNull();
    expect(projected.floorNumber).toBeNull();
    expect(projected.orientation).toBeNull();
    expect(projected.hasPrivateBath).toBe(false);
    expect(projected.hasBalcony).toBe(false);
    expect(projected.hasAirConditioner).toBe(false);
    expect(projected.houseTags).toEqual([]);

    const projectedWithMeta = projectRoomWithFieldMasking(
      {
        id: 'r2',
        housingId: 'h2',
        storeId: 's1',
        businessType: 'CENTRALIZED',
        houseCode: 'H-002',
        roomNumber: '101',
        roomTypeName: '阳光大床房',
        floorNumber: 3,
        insideAreaSqm: '28.5',
        orientation: '朝南',
        hasPrivateBath: true,
        hasBalcony: true,
        hasAirConditioner: false,
        houseTags: ['近地铁', '精装'],
        leaseState: 'VACANT',
        isDirty: false,
        isConfiguring: false,
        isFrozen: false,
        treatCheckOut: false,
        treatSublease: false,
        treatBarter: false,
        pricingAmount: '2900.00',
        lowPriceAmount: null,
        ownerFloorPrice: '2100.00',
        vacantDays: 5,
        version: 1,
      },
      ctx,
    );
    expect(projectedWithMeta.ownerFloorPrice).toBeNull();
    expect(projectedWithMeta.roomTypeName).toBe('阳光大床房');
    expect(projectedWithMeta.floorNumber).toBe(3);
    expect(projectedWithMeta.insideAreaSqm).toBe('28.50');
    expect(projectedWithMeta.orientation).toBe('朝南');
    expect(projectedWithMeta.hasPrivateBath).toBe(true);
    expect(projectedWithMeta.hasBalcony).toBe(true);
    expect(projectedWithMeta.hasAirConditioner).toBe(false);
    expect(projectedWithMeta.houseTags).toEqual(['近地铁', '精装']);

    const projectedWhitespaceArea = projectRoomWithFieldMasking(
      {
        ...projectedWithMeta,
        insideAreaSqm: '   ',
      },
      ctx,
    );
    expect(projectedWhitespaceArea.insideAreaSqm).toBeNull();
  });

  it('generates rent stages, calculates checkout settlement, and enforces 4-level audit sequence', () => {
    const stages = generateContractRentStages({
      contractStart: '2026-01-01',
      contractEnd: '2026-06-30',
      rentPrice: '3000.00',
      paymentMethodCode: 'quarterly',
      freeRentDays: 0,
    });
    expect(stages).toHaveLength(2);
    expect(stages[0].stageAmount).toBe('9000.00');

    const checkout = calculateCheckoutPreview({
      depositMoney: '3000.00',
      monthlyRent: '3000.00',
      contractStart: '2026-01-01',
      actualCheckoutDate: '2026-01-16',
      unpaidBillDebtSum: '500.00',
    });
    expect(checkout.proratedRentAmount).toBe('1500.00');
    expect(checkout.netRefundOrCollect).toBe('1000.00');

    const s0 = {
      auditStatus: 'PENDING' as const,
      reviewStatus: 'PENDING' as const,
      cashierStatus: 'PENDING' as const,
      finalAuditStatus: 'PENDING' as const,
    };
    expect(() => evaluateFlowAuditTransition(s0, 'REVIEW', 'APPROVED')).toThrow(/AUDIT must pass before REVIEW/);
    const s1 = evaluateFlowAuditTransition(s0, 'AUDIT', 'APPROVED');
    const s2 = evaluateFlowAuditTransition(s1, 'REVIEW', 'APPROVED');
    const s3 = evaluateFlowAuditTransition(s2, 'CASHIER', 'APPROVED');
    const s4 = evaluateFlowAuditTransition(s3, 'FINAL_AUDIT', 'APPROVED');
    expect(s4.finalAuditStatus).toBe('APPROVED');

    const qftAfterCashier = applyQftCashierAutoFinalSkip(s3);
    expect(qftAfterCashier.finalAuditStatus).toBe('SKIPPED');
    expect(qftAfterCashier.cashierStatus).toBe('APPROVED');
  });

  it('computes QFT bill balance summary buckets for bills and flows', () => {
    const summary = computeQftFinanceBalanceSummary([
      {
        tradeDirection: 'RECEIVABLE',
        receivableAmount: '1000.00',
        realAmount: '600.00',
        debtAmount: '400.00',
        serviceFeeAmount: '10.00',
        offsetAmount: '50.00',
      },
      {
        tradeDirection: 'PAYABLE',
        receivableAmount: '300.00',
        realAmount: '100.00',
        debtAmount: '200.00',
        serviceFeeAmount: '5.00',
        offsetAmount: '0.00',
      },
    ]);
    expect(summary.income.pendingRecv).toBe('400.00');
    expect(summary.income.received).toBe('600.00');
    expect(summary.income.offset).toBe('50.00');
    expect(summary.expense.pendingPay).toBe('200.00');
    expect(summary.expense.paid).toBe('100.00');
  });

  it('computes 3‰ technology service fee with half-up rounding to cents', () => {
    expect(computeTechnologyServiceFee('2712.80', '0.0030')).toBe('8.14');
    expect(computeTechnologyServiceFee('610.40', '0.0030')).toBe('1.83');
    expect(computeTechnologyServiceFee('20.00', '0.0030')).toBe('0.06');
    expect(computeTechnologyServiceFee('775.51', '0.0030')).toBe('2.33');
    expect(computeNetAfterTechnologyServiceFee('2712.80', '0.0030')).toBe('2704.66');
    expect(computeNetAfterTechnologyServiceFee('775.51', '0.0030')).toBe('773.18');
    // 0.005 边界：0.50 分按四舍五入进到 1 分，而不是浮点截断。
    expect(computeTechnologyServiceFee('1.50', '0.0030')).toBe('0.00');
    expect(computeTechnologyServiceFee('1.83', '0.0030')).toBe('0.01');
  });

  it('supports checkout extra adjustments, power-off protection windows, and full QFT room action matrices', () => {
    const adjusted = calculateCheckoutPreview({
      depositMoney: '3000.00',
      monthlyRent: '3000.00',
      contractStart: '2026-01-01',
      actualCheckoutDate: '2026-01-16',
      unpaidBillDebtSum: '500.00',
      extraAdjustments: [
        { label: '退房保洁费', direction: 'DEDUCT', amount: '150.00' },
        { label: '多余电费退款', direction: 'REFUND', amount: '45.00' },
      ],
    });
    expect(adjusted.extraDeductTotal).toBe('150.00');
    expect(adjusted.extraRefundTotal).toBe('45.00');
    expect(adjusted.netRefundOrCollect).toBe('895.00');

    // Overnight 18:00..09:00 protection window
    expect(isInPowerProtectionWindow(22, 18, 9)).toBe(true);
    expect(isInPowerProtectionWindow(6, 18, 9)).toBe(true);
    expect(isInPowerProtectionWindow(14, 18, 9)).toBe(false);
    // Daytime window 09:00..17:00 & disabled window 18..18
    expect(isInPowerProtectionWindow(12, 9, 17)).toBe(true);
    expect(isInPowerProtectionWindow(20, 9, 17)).toBe(false);
    expect(isInPowerProtectionWindow(12, 18, 18)).toBe(false);

    const reservedActions = evaluateRoomAvailableActions({ leaseState: 'RESERVED', isFrozen: false }, [], true);
    expect(reservedActions).toContain('register_tenant');
    expect(reservedActions).toContain('refund_deposit');

    const leasedActions = evaluateRoomAvailableActions({ leaseState: 'LEASED', isFrozen: false }, [], true);
    expect(leasedActions).toContain('extend');
    expect(leasedActions).toContain('cash_coupon');
    expect(leasedActions).toContain('add_arrears');
    expect(leasedActions).toContain('edit_room');
  });

  it('applies annualEscalationPct accurately across multi-year lease stages', () => {
    const flatStages = generateContractRentStages({
      contractStart: '2026-01-01',
      contractEnd: '2027-12-31',
      rentPrice: '2000.00',
      paymentMethodCode: 'yearly',
      annualEscalationPct: 0,
    });
    expect(flatStages).toHaveLength(2);
    expect(flatStages[0].stageAmount).toBe('24000.00');
    expect(flatStages[1].stageAmount).toBe('24000.00');

    const escalated = generateContractRentStages({
      contractStart: '2026-01-01',
      contractEnd: '2027-12-31',
      rentPrice: '2000.00',
      paymentMethodCode: 'quarterly',
      annualEscalationPct: 5,
    });
    expect(escalated).toHaveLength(8);
    expect(escalated[0].stageAmount).toBe('6000.00');
    expect(escalated[3].stageAmount).toBe('6000.00');
    expect(escalated[4].stageAmount).toBe('6300.00');
    expect(escalated[7].stageAmount).toBe('6300.00');

    const jan31Stages = generateContractRentStages({
      contractStart: '2026-01-31',
      contractEnd: '2027-01-30',
      rentPrice: '3000.00',
      paymentMethodCode: 'monthly',
    });
    expect(jan31Stages).toHaveLength(12);
    expect(jan31Stages[1]).toMatchObject({ startDate: '2026-02-28', endDate: '2026-03-30', stageAmount: '3000.00' });
    expect(jan31Stages[11]).toMatchObject({ startDate: '2026-12-31', endDate: '2027-01-30', stageAmount: '3000.00' });

    const partialTrailingStages = generateContractRentStages({
      contractStart: '2026-01-01',
      contractEnd: '2026-04-15',
      rentPrice: '3000.00',
      paymentMethodCode: 'quarterly',
    });
    expect(partialTrailingStages).toHaveLength(2);
    expect(partialTrailingStages[0]).toMatchObject({
      startDate: '2026-01-01',
      endDate: '2026-03-31',
      stageAmount: '9000.00',
    });
    expect(partialTrailingStages[1]).toMatchObject({
      startDate: '2026-04-01',
      endDate: '2026-04-15',
      stageAmount: '1500.00',
    });
  });
});

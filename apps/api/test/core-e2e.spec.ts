import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { decryptPii, hmacBlindIndex } from '@mengine/domain-rules';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import {
  QFT_BILLS_ITEMS_HEADERS,
  QFT_BILLS_SUMMARY_HEADERS,
  QFT_FLOWS_ITEMS_HEADERS,
  QFT_FLOWS_SUMMARY_HEADERS,
} from '../src/modules/finance/finance-excel.service';
import { withHomeSettingsRestore } from './home-settings-restore';
import { invalidPhoneWritebacks, unsupportedPhoneUpdates } from './phone-writeback-cases';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

describe('mengine-rental Core 5-Domain NestJS Fastify E2E (Live PostgreSQL 16 FORCE RLS)', () => {
  let app: NestFastifyApplication;
  let adminAlphaToken = '';

  async function req(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, opts?: { token?: string; body?: unknown; headers?: Record<string, string> }) {
    const res = await app.inject({
      method,
      url,
      headers: {
        ...(opts?.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts?.body ? { 'content-type': 'application/json' } : {}),
        ...(opts?.headers || {}),
      },
      payload: opts?.body ? JSON.stringify(opts.body) : undefined,
    });
    const text = res.body;
    const json = text ? JSON.parse(text) : null;
    return { status: res.statusCode, json };
  }

  async function reqBinary(url: string, token: string) {
    const res = await app.inject({
      method: 'GET',
      url,
      headers: { authorization: `Bearer ${token}` },
    });
    return { status: res.statusCode, headers: res.headers, buffer: res.rawPayload };
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(
      AppModule,
      new FastifyAdapter({ logger: false, bodyLimit: 20 * 1024 * 1024, maxParamLength: 2048 }),
      { logger: false },
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('enforces multi-company auth switching and strict cross-tenant RLS isolation', async () => {
    const loginRes = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.json.data.availableCompanies.length).toBe(2);
    adminAlphaToken = loginRes.json.data.tokens.accessToken;

    // Switch to Demo Beta
    const switchRes = await req('POST', '/api/v1/auth/switch-company', {
      token: adminAlphaToken,
      body: { companyId: DEMO_IDS.companyBeta },
    });
    expect(switchRes.status).toBe(200);
    const betaToken = switchRes.json.data.accessToken;

    // Previous Alpha token is invalidated as soon as session switched to Beta!
    const staleAlphaRes = await req('GET', '/api/v1/auth/me', { token: adminAlphaToken });
    expect(staleAlphaRes.status).toBe(401);

    // Beta token MUST NOT see Alpha's room or bill (RLS enforces 404)
    const crossRoom = await req('GET', `/api/v1/rooms/${DEMO_IDS.roomAlphaJointA}`, { token: betaToken });
    expect(crossRoom.status).toBe(404);
    const crossBill = await req('GET', `/api/v1/finance/bills/${DEMO_IDS.billAlphaPending}`, { token: betaToken });
    expect(crossBill.status).toBe(404);

    // Beta token sees Beta room
    const betaRoom = await req('GET', `/api/v1/rooms/${DEMO_IDS.roomBetaWhole1}`, { token: betaToken });
    expect(betaRoom.status).toBe(200);

    // Switch back cleanly and refresh fresh adminAlphaToken
    const backRes = await req('POST', '/api/v1/auth/switch-company', {
      token: betaToken,
      body: { companyId: DEMO_IDS.companyAlpha },
    });
    expect(backRes.status).toBe(200);
    adminAlphaToken = backRes.json.data.accessToken;
  });

  it('enforces 16-flag VisibleRangePolicy & physical server-side field masking for restricted agent', async () => {
    const loginAgent = await req('POST', '/api/v1/auth/login', {
      body: { account: 'agent@demo.local', password: 'DemoPass123!' },
    });
    expect(loginAgent.status).toBe(200);
    const agentToken = loginAgent.json.data.tokens.accessToken;

    const roomsRes = await req('GET', '/api/v1/rooms?pageSize=100', { token: agentToken });
    const statsRes = await req('GET', '/api/v1/rooms/statistics', { token: agentToken });
    expect(roomsRes.status).toBe(200);
    expect(statsRes.status).toBe(200);

    const visibleIds = roomsRes.json.data.map((r: { id: string }) => r.id);
    // List count MUST exactly match statistics totalRooms (shared DataScopePredicateBuilder)
    expect(roomsRes.json.meta.pagination.total).toBe(statsRes.json.data.totalRooms);
    // Frozen room managed by another manager MUST be excluded because canSeeRoomIsFreeze=false
    expect(visibleIds).not.toContain(DEMO_IDS.roomAlphaFrozen);
    // Floor price MUST be physically stripped on server & _fieldPermissions set to false
    for (const r of roomsRes.json.data) {
      expect(r.ownerFloorPrice).toBeNull();
      expect(r._fieldPermissions.viewHouseJoePrice).toBe(false);
    }
  });

  it('resolves 4-tier rule inheritance (STORE overrides COMPANY) with source provenance', async () => {
    const putRule = await req('PUT', `/api/v1/rules/STORE/${DEMO_IDS.storePudong}`, {
      token: adminAlphaToken,
      body: {
        ruleDomain: 'RENTAL_DEFAULT',
        businessType: 'WHOLE',
        ruleKey: 'rental_defaults:WHOLE',
        rulePayload: { burnHouseWarnDays: 18 },
      },
    });
    expect(putRule.status).toBe(200);

    const eff = await req(
      'GET',
      `/api/v1/rules/effective?ruleDomain=RENTAL_DEFAULT&businessType=WHOLE&storeId=${DEMO_IDS.storePudong}`,
      { token: adminAlphaToken },
    );
    expect(eff.status).toBe(200);
    const entry = eff.json.data.find((e: { ruleKey: string }) => e.ruleKey === 'rental_defaults:WHOLE');
    expect(entry.sourceScope).toBe('STORE');
    expect(entry.effectiveValue.burnHouseWarnDays).toBe(18);
    expect(entry.effectiveValue.tenantsAdvanceDays).toBe(15);
    expect(entry.keySources.burnHouseWarnDays).toBe('STORE');
    expect(entry.keySources.tenantsAdvanceDays).toBe('COMPANY');
  });

  it('executes complete vertical lifecycle: housing -> contract -> sign -> settle (idempotent) -> 4-stage flow audit -> reverse + audit alert -> checkout', async () => {
    const uniqueSuffix = randomUUID().slice(0, 6).toUpperCase();
    // 1. Create housing + 1 room
    const hRes = await req('POST', '/api/v1/housings', {
      token: adminAlphaToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        houseCode: `E2E-${uniqueSuffix}`,
        doorNumber: `888-${uniqueSuffix}`,
        roomCount: 1,
        defaultPricingAmount: '3200.00',
        ownerFloorPrice: '2500.00',
      },
    });
    expect(hRes.status).toBe(201);

    const hDetail = await req('GET', `/api/v1/housings/${hRes.json.data.id}`, { token: adminAlphaToken });
    const roomId = hDetail.json.data.rooms[0].id;

    // 2. Create tenant contract
    const cRes = await req('POST', '/api/v1/contracts', {
      token: adminAlphaToken,
      body: {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        housingId: hRes.json.data.id,
        roomId,
        counterpartyName: '测试签约租客',
        counterpartyPhone: '13911112222',
        contractStart: '2026-11-01',
        contractEnd: '2027-10-31',
        rentPrice: '3200.00',
        depositMoney: '3200.00',
        paymentMethodCode: 'monthly',
      },
    });
    expect(cRes.status).toBe(201);
    const contractId = cRes.json.data.id;
    expect(cRes.json.data).toMatchObject({
      lifecycleVersion: 2, contractStatus: 'TO_BE_SIGNED', tabStatus: '待签字', displayStatus: '待签字',
      allowedActions: { checkout: true, exchange: true, renew: true },
    });

    const signRes = await req('POST', `/api/v1/contracts/${contractId}/sign`, {
      token: adminAlphaToken,
      body: { signMode: 'ELECTRONIC_CA', paperFileUrls: [] },
    });
    expect(signRes.status).toBe(200);
    expect(signRes.json.data).toMatchObject({ contractStatus: 'ACTIVE', afterAuditStatus: 'NOT_REQUIRED' });
    const roomAfterSign = await req('GET', `/api/v1/rooms/${roomId}`, { token: adminAlphaToken });
    expect(roomAfterSign.json.data).toMatchObject({ leaseState: 'LEASED', activeContract: { id: contractId } });

    // 4. Find contract bill & test idempotent settle
    const billsRes = await req('GET', '/api/v1/finance/bills?pageSize=50', { token: adminAlphaToken });
    const bill = billsRes.json.data.find((b: { contractId: string }) => b.contractId === contractId);
    expect(bill).toBeTruthy();

    const settleIdemKey = `e2e-settle-${randomUUID()}`;
    const settle1 = await req('POST', `/api/v1/finance/bills/${bill.id}/settle`, {
      token: adminAlphaToken,
      headers: { 'Idempotency-Key': settleIdemKey },
      body: {
        paymentMethodCode: 'wechat_pay',
        tradeAmount: bill.debtAmount,
        transactionAt: new Date().toISOString(),
        evidencePictureUrls: [],
        version: bill.version,
      },
    });
    expect(settle1.status).toBe(200);
    const flow = settle1.json.data;

    // Exact replay with same Idempotency-Key must return same flow without throwing conflict or double-counting
    const settleReplay = await req('POST', `/api/v1/finance/bills/${bill.id}/settle`, {
      token: adminAlphaToken,
      headers: { 'Idempotency-Key': settleIdemKey },
      body: {
        paymentMethodCode: 'wechat_pay',
        tradeAmount: bill.debtAmount,
        transactionAt: new Date().toISOString(),
        evidencePictureUrls: [],
        version: bill.version,
      },
    });
    expect(settleReplay.status).toBe(200);
    expect(settleReplay.json.data.id).toBe(flow.id);

    // 5. QFT 三级审批：审核 → 复核 → 出纳（出纳通过后终审自动 SKIPPED）
    const t1 = await req('POST', `/api/v1/finance/flows/${flow.id}/audit-transition`, {
      token: adminAlphaToken,
      body: { stage: 'AUDIT', decision: 'APPROVED', version: flow.version },
    });
    expect(t1.status).toBe(200);
    const t2 = await req('POST', `/api/v1/finance/flows/${flow.id}/audit-transition`, {
      token: adminAlphaToken,
      body: { stage: 'REVIEW', decision: 'APPROVED', version: t1.json.data.version },
    });
    expect(t2.status).toBe(200);
    const t3 = await req('POST', `/api/v1/finance/flows/${flow.id}/audit-transition`, {
      token: adminAlphaToken,
      body: { stage: 'CASHIER', decision: 'APPROVED', version: t2.json.data.version },
    });
    expect(t3.status).toBe(200);
    expect(t3.json.data.cashierStatus).toBe('APPROVED');
    expect(t3.json.data.finalAuditStatus).toBe('SKIPPED');

    // 6. Reverse flow -> must reopen bill AND generate mandatory AuditTodoAlert
    const revRes = await req('POST', `/api/v1/finance/flows/${flow.id}/reverse`, {
      token: adminAlphaToken,
      headers: { 'Idempotency-Key': `e2e-rev-${randomUUID()}` },
      body: { reverseReason: 'E2E 误入账冲正测试', version: t3.json.data.version },
    });
    expect(revRes.status).toBe(200);
    expect(revRes.json.data.natureCode).toBe('REVERSAL');

    const reopenedBill = await req('GET', `/api/v1/finance/bills/${bill.id}`, { token: adminAlphaToken });
    expect(reopenedBill.json.data.billStatus).toBe('PENDING');

    const alertsRes = await req('GET', '/api/v1/audit-alerts?isAcknowledged=false', { token: adminAlphaToken });
    const revAlert = alertsRes.json.data.find((a: { entityId: string; alertType: string }) => a.entityId === flow.id && a.alertType === 'FLOW_REVERSED');
    expect(revAlert).toBeTruthy();

    const ackRes = await req('POST', `/api/v1/audit-alerts/${revAlert.id}/acknowledge`, { token: adminAlphaToken });
    expect(ackRes.status).toBe(200);
    expect(ackRes.json.data.isAcknowledged).toBe(true);

    // 7. Checkout preview & execute -> contract SETTLED_CLOSED and room returns to VACANT
    const latestContract = await req('GET', `/api/v1/contracts/${contractId}`, { token: adminAlphaToken });
    const previewRes = await req('GET', `/api/v1/contracts/${contractId}/checkout-preview?actualCheckoutDate=2026-11-16`, {
      token: adminAlphaToken,
    });
    expect(previewRes.status).toBe(200);

    const checkoutRes = await req('POST', `/api/v1/contracts/${contractId}/checkout`, {
      token: adminAlphaToken,
      body: {
        actualCheckoutDate: '2026-11-16',
        checkoutTypeCode: 'normal_expire',
        refundAccountName: '测试签约租客',
        refundAccountNo: '6222021001112229999',
        version: latestContract.json.data.version,
      },
    });
    expect(checkoutRes.status).toBe(200);
    expect(checkoutRes.json.data.contractStatus).toBe('SETTLED_CLOSED');

    const roomAfterCheckout = await req('GET', `/api/v1/rooms/${roomId}`, { token: adminAlphaToken });
    expect(roomAfterCheckout.json.data.leaseState).toBe('VACANT');
    const countsUrl = '/api/v1/contracts/summary-counts?rentType=TENANT_RECEIVABLE';
    const countsBefore = await req('GET', countsUrl, { token: adminAlphaToken });
    const recycled = await req('POST', `/api/v1/housings/${hRes.json.data.id}/soft-delete`, { token: adminAlphaToken });
    expect(recycled.status).toBe(200);

    const query = new URLSearchParams({
      rentType: 'TENANT_RECEIVABLE', tabStatus: '已退房', contractStatus: 'SETTLED_CLOSED',
      keyword: checkoutRes.json.data.contractNo,
    });
    const list = await req('GET', `/api/v1/contracts?${query}`, { token: adminAlphaToken });
    expect(list.status).toBe(200);
    expect(list.json.data).toEqual([expect.objectContaining({
      id: contractId, tabStatus: '已退房', displayStatus: '房源已删除',
    })]);
    const countsAfter = await req('GET', countsUrl, { token: adminAlphaToken });
    expect(countsAfter.json.data).toMatchObject({
      allCount: countsBefore.json.data.allCount, settledCount: countsBefore.json.data.settledCount,
    });
    const counts = countsAfter.json.data;
    expect(counts.allCount).toBe(counts.toBeSignCount + counts.activeCount + counts.renewedCount + counts.settledCount);

  });

  it('enforces 4-stage entrust payout math, propagates before-sign approval, and transfers assets on resign', async () => {
    // Bad 4-stage payout -> 400
    const badPayout = await req('POST', '/api/v1/finance/payouts', {
      token: adminAlphaToken,
      headers: { 'Idempotency-Key': `e2e-bad-pay-${randomUUID()}` },
      body: {
        financeFlowId: DEMO_IDS.flowAlphaPayable,
        walletId: DEMO_IDS.walletAlpha,
        storeId: DEMO_IDS.storePudong,
        publicTag: 'PRIVATE_PERSON',
        shouldAmount: '100.00',
        platformFee: '70.00',
        channelFee: '50.00',
        payeeName: '测试失败代付',
        bankAccountNo: '6222021001112220000',
        bankName: '示例银行',
      },
    });
    expect(badPayout.status).toBe(400);

    // Valid 4-stage payout -> 201
    const goodPayout = await req('POST', '/api/v1/finance/payouts', {
      token: adminAlphaToken,
      headers: { 'Idempotency-Key': `e2e-good-pay-${randomUUID()}` },
      body: {
        financeFlowId: DEMO_IDS.flowAlphaPayable,
        walletId: DEMO_IDS.walletAlpha,
        storeId: DEMO_IDS.storePudong,
        publicTag: 'PRIVATE_PERSON',
        shouldAmount: '1000.00',
        platformFee: '10.00',
        channelFee: '5.00',
        payeeName: '赵房东（示例）',
        bankAccountNo: '6222021001112223334',
        bankName: '中国工商银行',
      },
    });
    expect(goodPayout.status).toBe(201);
    expect(goodPayout.json.data.finalNetAmount).toBe('985.00');

    // Onboard temporary member and resign-transfer to admin
    const positions = await req('GET', '/api/v1/rbac/positions', { token: adminAlphaToken });
    const posId = positions.json.data[0].id;
    const empSuffix = randomUUID().slice(0, 6).toUpperCase();
    const onboard = await req('POST', '/api/v1/org/members', {
      token: adminAlphaToken,
      body: {
        phone: `138${Math.floor(10000000 + Math.random() * 89999999)}`,
        realName: `离职交接测试_${empSuffix}`,
        storeId: DEMO_IDS.storePudong,
        positionId: posId,
        userNumber: `EMP-TMP-${empSuffix}`,
      },
    });
    expect(onboard.status).toBe(201);

    const resignRes = await req('POST', `/api/v1/org/members/${onboard.json.data.id}/resign-transfer`, {
      token: adminAlphaToken,
      body: {
        successorMemberId: DEMO_IDS.memberAlphaAdmin,
        leaveDate: '2026-11-22',
        leaveReason: 'E2E 离职交接测试',
      },
    });
    expect(resignRes.status).toBe(200);
    expect(typeof resignRes.json.data.transferredRooms).toBe('number');

    // Check seeded TENANT_BEFORE_SIGN approval propagation idempotently
    const beforeApproval = await req('GET', `/api/v1/approvals/${DEMO_IDS.approvalAlpha1}`, { token: adminAlphaToken });
    if (beforeApproval.status === 200 && beforeApproval.json.data.auditStatus === 'PENDING') {
      const approveRes = await req('POST', `/api/v1/approvals/${DEMO_IDS.approvalAlpha1}/decision`, {
        token: adminAlphaToken,
        body: { decision: 'APPROVE', comment: 'E2E 签前审批通过', version: beforeApproval.json.data.version },
      });
      expect(approveRes.status).toBe(200);
      const updatedContract = await req('GET', `/api/v1/contracts/${DEMO_IDS.contractAlphaPendingBefore}`, {
        token: adminAlphaToken,
      });
      expect(updatedContract.json.data.contractStatus).toBe('TO_BE_SIGNED');
    }
  });

  it('executes full QFT operational parity flows: deposit lock, delivery assets, blacklist 409, CRM convert, IoT, WorkOrder post, WeChat, HR & recycle bin', async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();

    // 1. Delivery assets roundtrip + enriched statistics
    const assetsGet = await req('GET', `/api/v1/rooms/${DEMO_IDS.roomAlphaJointA}/delivery-assets`, {
      token: adminAlphaToken,
    });
    expect(assetsGet.status).toBe(200);
    expect(assetsGet.json.data.items.length).toBeGreaterThanOrEqual(2);

    const statsRes = await req('GET', '/api/v1/rooms/statistics', { token: adminAlphaToken });
    expect(statsRes.status).toBe(200);
    expect(statsRes.json.data.byBusinessType.JOINT.total).toBeGreaterThanOrEqual(1);
    expect(statsRes.json.data.vacancyBuckets).toBeDefined();

    // 2. Blacklist interception (409 CONFLICT), then clean delete
    const blkPhone = `139${Math.floor(10000000 + Math.random() * 89999999)}`;
    const blkCreate = await req('POST', '/api/v1/contracts/blacklist', {
      token: adminAlphaToken,
      body: {
        personName: `黑名单拦截测试_${suffix}`,
        phone: blkPhone,
        idType: 'ID_CARD',
        reason: 'E2E 欠租失联风控拦截验证',
      },
    });
    expect(blkCreate.status).toBe(201);

    const blockedContract = await req('POST', '/api/v1/contracts', {
      token: adminAlphaToken,
      body: {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'JOINT',
        contractType: 'STANDARD_ELECTRONIC',
        housingId: DEMO_IDS.housingAlphaJoint,
        roomId: DEMO_IDS.roomAlphaJointB,
        counterpartyName: '拦截测试客',
        counterpartyPhone: blkPhone,
        counterpartyIdType: 'ID_CARD',
        contractStart: '2026-12-01',
        contractEnd: '2027-11-30',
        rentPrice: '2300.00',
        depositMoney: '2300.00',
        paymentMethodCode: 'monthly',
        freeRentDays: 0,
      },
    });
    expect(blockedContract.status).toBe(409);

    const blkDel = await req('DELETE', `/api/v1/contracts/blacklist/${blkCreate.json.data.id}`, {
      token: adminAlphaToken,
    });
    expect(blkDel.status).toBe(204);

    // 3. CRM Reserve Housing -> Submit Approval -> Approve -> Convert -> SoftDelete -> Recycle Bin -> Restore
    const rhRes = await req('POST', '/api/v1/crm/reserve-housings', {
      token: adminAlphaToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        businessType: 'WHOLE',
        plateType: 'PRIVATE',
        propertyAddress: `储备转正式测试_${suffix}`,
        ownerSurname: '赵示例',
        ownerPhone: '13811112222',
        expectedPrice: '4200.00',
      },
    });
    expect(rhRes.status).toBe(201);
    const rhId = rhRes.json.data.id;

    const subAppRes = await req('POST', `/api/v1/crm/reserve-housings/${rhId}/submit-approval`, {
      token: adminAlphaToken,
    });
    expect(subAppRes.status).toBe(200);
    const appDetail = await req('GET', `/api/v1/approvals/${subAppRes.json.data.approvalId}`, {
      token: adminAlphaToken,
    });
    expect(appDetail.status).toBe(200);

    const appDecide = await req('POST', `/api/v1/approvals/${subAppRes.json.data.approvalId}/decision`, {
      token: adminAlphaToken,
      body: { decision: 'APPROVE', comment: 'E2E 储备房源审批通过', version: appDetail.json.data.version },
    });
    expect(appDecide.status).toBe(200);

    const convertRes = await req('POST', `/api/v1/crm/reserve-housings/${rhId}/convert`, {
      token: adminAlphaToken,
      body: {
        communityId: DEMO_IDS.communityAlpha1,
        doorNumber: `990${suffix.slice(0, 2)}室`,
        roomNumber: '整套',
        pricingAmount: '4600.00',
        ownerFloorPrice: '3800.00',
      },
    });
    expect(convertRes.status).toBe(200);
    const convHousingId = convertRes.json.data.housingId;
    const convRoomId = convertRes.json.data.roomId;

    // Register deposit lock on the newly converted vacant room
    const depRes = await req('POST', `/api/v1/rooms/${convRoomId}/register-deposit`, {
      token: adminAlphaToken,
      body: {
        counterpartyName: `定金客_${suffix}`,
        counterpartyPhone: '13922223333',
        depositAmount: '1000.00',
        expectedMoveInDate: '2026-12-10',
      },
    });
    expect(depRes.status).toBe(200);
    expect(depRes.json.data.room.leaseState).toBe('RESERVED');

    // Create a clean extra housing solely for recycle-bin soft-delete + restore verification
    const tmpHousing = await req('POST', '/api/v1/housings', {
      token: adminAlphaToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        houseCode: `FY-DEL-${suffix}`,
        doorNumber: `88-${suffix}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
      },
    });
    expect(tmpHousing.status).toBe(201);
    const softDel = await req('POST', `/api/v1/housings/${tmpHousing.json.data.id}/soft-delete`, {
      token: adminAlphaToken,
    });
    expect(softDel.status).toBe(200);
    const binList = await req('GET', '/api/v1/recycle-bin/housings', { token: adminAlphaToken });
    expect(binList.status).toBe(200);
    expect(binList.json.data.some((h: { id: string }) => h.id === tmpHousing.json.data.id)).toBe(true);
    const binRestore = await req('POST', `/api/v1/recycle-bin/housings/${tmpHousing.json.data.id}/restore`, {
      token: adminAlphaToken,
    });
    expect(binRestore.status).toBe(200);
    expect(convHousingId).toBeTruthy();

    // 4. IoT real implementation: brands, devices, summary, commands, lock passwords, utility rules
    const brandsRes = await req('GET', '/api/v1/iot/brands', { token: adminAlphaToken });
    expect(brandsRes.status).toBe(200);
    expect(brandsRes.json.data.length).toBeGreaterThanOrEqual(30);

    const companyScope = await req('PUT', '/api/v1/auth/work-context', {
      token: adminAlphaToken,
      body: { mode: 'COMPANY' },
    });
    expect(companyScope.status).toBe(200);

    const [iotList, iotSummary] = await Promise.all([
      req('GET', '/api/v1/iot/devices', { token: adminAlphaToken }),
      req('GET', '/api/v1/iot/devices/summary', { token: adminAlphaToken }),
    ]).finally(async () => {
      const restored = await req('PUT', '/api/v1/auth/work-context', {
        token: adminAlphaToken,
        body: { mode: 'STORE', storeId: DEMO_IDS.storePudong },
      });
      expect(restored.status).toBe(200);
    });
    expect(iotList.status).toBe(200);
    expect(iotList.json.data.length).toBeGreaterThanOrEqual(5);
    expect(iotSummary.status).toBe(200);
    expect(iotSummary.json.data.total).toBeGreaterThanOrEqual(5);

    const elecDev = iotList.json.data.find((d: { deviceType: string }) => d.deviceType === 'ELECTRICITY_METER');
    const cmdRes = await req('POST', `/api/v1/iot/devices/${elecDev.id}/commands`, {
      token: adminAlphaToken,
      body: { commandType: 'RECHARGE', amount: '50.0000' },
    });
    expect(cmdRes.status).toBe(200);
    expect(Number(cmdRes.json.data.surplusQuantity)).toBeGreaterThan(0);

    const lockDev = iotList.json.data.find((d: { deviceType: string }) => d.deviceType === 'SMART_LOCK');
    const pwdsRes = await req('GET', `/api/v1/iot/devices/${lockDev.id}/passwords`, { token: adminAlphaToken });
    expect(pwdsRes.status).toBe(200);

    const rulesRes = await req('GET', '/api/v1/iot/utility-rules', { token: adminAlphaToken });
    expect(rulesRes.status).toBe(200);
    expect(rulesRes.json.data.length).toBeGreaterThanOrEqual(2);

    // 5. Work Order lifecycle -> Post to Finance -> check linked FinanceBill
    const woCreate = await req('POST', '/api/v1/work-orders', {
      token: adminAlphaToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        roomId: DEMO_IDS.roomAlphaJointA,
        kind: 'REPAIR',
        source: 'PC',
        description: `E2E 浴室水阀维修_${suffix}`,
        directEnterRepair: true,
        responsibility: 'TENANT',
        collectCost: '160.00',
        partsCost: '90.00',
      },
    });
    expect(woCreate.status).toBe(201);
    const woId = woCreate.json.data.id;

    const woPost = await req('POST', `/api/v1/work-orders/${woId}/post-to-finance`, {
      token: adminAlphaToken,
      body: { tradeDate: '2026-11-22', version: 1 },
    });
    expect(woPost.status).toBe(200);
    expect(woPost.json.data.creditPostStatus).toBe('POSTED');
    expect(woPost.json.data.billAmount).toBe('160.00');

    // 6. Finance extensions + WeChat + HR + Reports/Dashboard
    const [billItemsRes, arrearsRes, planRes, complainsRes, viewingsRes, checkoutReqRes, hrRes, payrollsRes, dashRes, repRes] =
      await Promise.all([
        req('GET', '/api/v1/finance/bill-items', { token: adminAlphaToken }),
        req('GET', '/api/v1/finance/arrears', { token: adminAlphaToken }),
        req('GET', '/api/v1/finance/plan', { token: adminAlphaToken }),
        req('GET', '/api/v1/wechat/complains', { token: adminAlphaToken }),
        req('GET', '/api/v1/wechat/viewings', { token: adminAlphaToken }),
        req('GET', '/api/v1/wechat/checkout-requests', { token: adminAlphaToken }),
        req('GET', '/api/v1/hr/overview', { token: adminAlphaToken }),
        req('GET', '/api/v1/hr/payrolls', { token: adminAlphaToken }),
        req('GET', '/api/v1/reports/dashboard', { token: adminAlphaToken }),
        req('GET', '/api/v1/reports/summary', { token: adminAlphaToken }),
      ]);
    expect(billItemsRes.status).toBe(200);
    expect(arrearsRes.status).toBe(200);
    expect(planRes.status).toBe(200);
    expect(complainsRes.status).toBe(200);
    expect(viewingsRes.status).toBe(200);
    expect(checkoutReqRes.status).toBe(200);
    expect(hrRes.status).toBe(200);
    expect(payrollsRes.status).toBe(200);
    expect(dashRes.status).toBe(200);
    expect(repRes.status).toBe(200);
    expect(dashRes.json.data.roomOverview.totalRooms).toBeGreaterThanOrEqual(9);
  });

  it('enforces strict QFT workflows across all 9 domains (subState, deposit refund gate, extend/freeze/checkout gate, cleaning dirty-clear, finance policy, IoT overnight protection, SMS & org)', async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();

    // Backup existing COMPANY AUDIT_GATE & FINANCE_POLICY to restore in finally
    const [origAuditRes, origFinRes] = await Promise.all([
      req('GET', '/api/v1/rules/effective?ruleDomain=AUDIT_GATE', { token: adminAlphaToken }),
      req('GET', '/api/v1/rules/effective?ruleDomain=FINANCE_POLICY', { token: adminAlphaToken }),
    ]);
    expect(origAuditRes.status).toBe(200);
    expect(origFinRes.status).toBe(200);
    const origAuditPayload = (origAuditRes.json.data[0]?.effectiveValue || {}) as Record<string, unknown>;
    const origFinPayload = (origFinRes.json.data[0]?.effectiveValue || {}) as Record<string, unknown>;

    const putCompanyRule = (ruleDomain: 'AUDIT_GATE' | 'FINANCE_POLICY', ruleKey: string, rulePayload: Record<string, unknown>) =>
      req('PUT', `/api/v1/rules/COMPANY/${DEMO_IDS.companyAlpha}`, {
        token: adminAlphaToken,
        body: { ruleDomain, businessType: null, ruleKey, rulePayload },
      });

    try {
      // 1. Property subState filter & enriched Room Detail (smartDevices + earnestSummary)
      const [dirtyRes, detailRes] = await Promise.all([
        req('GET', '/api/v1/rooms?subState=DIRTY', { token: adminAlphaToken }),
        req('GET', `/api/v1/rooms/${DEMO_IDS.roomAlphaJointA}`, { token: adminAlphaToken }),
      ]);
      expect(dirtyRes.status).toBe(200);
      expect(detailRes.status).toBe(200);
      expect(Array.isArray(detailRes.json.data.smartDevices)).toBe(true);
      expect(detailRes.json.data.earnestSummary).toBeDefined();

      // Create an isolated housing + vacant room for strict QFT lifecycle
      const houseCode = `FY-QFT-${suffix}`;
      const hCreate = await req('POST', '/api/v1/housings', {
        token: adminAlphaToken,
        body: {
          storeId: DEMO_IDS.storePudong,
          communityId: DEMO_IDS.communityAlpha1,
          businessType: 'WHOLE',
          houseCode,
          doorNumber: `77-${suffix}`,
          roomCount: 1,
          defaultPricingAmount: '2800.00',
        },
      });
      expect(hCreate.status).toBe(201);
      const roomListRes = await req('GET', `/api/v1/rooms?keyword=${houseCode}`, { token: adminAlphaToken });
      expect(roomListRes.status).toBe(200);
      const room = roomListRes.json.data[0] as { id: string; storeId: string; housingId: string; version: number };
      expect(room).toBeTruthy();

      // 2. Deposit register -> earnestRefund approval gate -> approve -> room released to VACANT
      await putCompanyRule('AUDIT_GATE', 'contract_gates', {
        ...origAuditPayload,
        earnestRegister: false,
        earnestRefund: true,
        tenantsBefore: false,
        tenantsAfter: false,
        tenantCheckout: true,
        deliveryOrder: true,
        couponGrant: false,
      });

      const depLock = await req('POST', `/api/v1/rooms/${room.id}/register-deposit`, {
        token: adminAlphaToken,
        body: {
          counterpartyName: `退定测试客_${suffix}`,
          counterpartyPhone: '13955556666',
          depositAmount: '800.00',
          expectedMoveInDate: '2026-12-20',
          remark: 'E2E定金锁房与退定测试',
        },
      });
      expect(depLock.status).toBe(200);
      expect(depLock.json.data.room.leaseState).toBe('RESERVED');

      const depRefund = await req('POST', `/api/v1/rooms/${room.id}/refund-deposit`, {
        token: adminAlphaToken,
        body: { earnestBillId: depLock.json.data.billId, refundAmount: '800.00', reason: 'E2E协商退定释放' },
      });
      expect(depRefund.status).toBe(200);
      expect(depRefund.json.data.mode).toBe('PENDING_APPROVAL');

      const pendingRefundApprovals = await req('GET', '/api/v1/approvals?bizScene=EARNEST_REFUND&auditStatus=PENDING', {
        token: adminAlphaToken,
      });
      expect(pendingRefundApprovals.status).toBe(200);
      const refundAppr = pendingRefundApprovals.json.data.find(
        (a: { bizEntityId: string }) => a.bizEntityId === room.id,
      );
      expect(refundAppr).toBeTruthy();
      const approveRefund = await req('POST', `/api/v1/approvals/${refundAppr.id}/decision`, {
        token: adminAlphaToken,
        body: { decision: 'APPROVE', comment: 'E2E 退定审批通过', version: refundAppr.version },
      });
      expect(approveRefund.status).toBe(200);
      const roomAfterRefund = await req('GET', `/api/v1/rooms/${room.id}`, { token: adminAlphaToken });
      expect(roomAfterRefund.json.data.leaseState).toBe('VACANT');

      // 3. Delivery assets save + delivery approval submission + coupon grant
      const delivery = await req('GET', `/api/v1/rooms/${room.id}/delivery-assets`, { token: adminAlphaToken });
      expect(delivery.status).toBe(200);
      const saveDel = await req('PUT', `/api/v1/rooms/${room.id}/delivery-assets`, {
        token: adminAlphaToken,
        body: {
          expectedVersion: delivery.json.data.version,
          items: [{ itemCode: 'AC_01', itemName: '格力空调', quantity: 1, unitValue: '2200.00', condition: 'GOOD', isVerified: true }],
        },
      });
      expect(saveDel.status).toBe(200);
      const submitDelAppr = await req('POST', `/api/v1/rooms/${room.id}/submit-delivery-approval`, {
        token: adminAlphaToken,
      });
      expect(submitDelAppr.status).toBe(200);
      const couponRes = await req('POST', `/api/v1/rooms/${room.id}/coupons`, {
        token: adminAlphaToken,
        body: { roomId: room.id, couponName: `E2E补贴券_${suffix}`, couponType: 'CASH', amount: '120.00' },
      });
      expect(couponRes.status).toBe(200);

      // 4. Contract create (otherFees + generateAllStageBills) -> paper sign -> extend -> freeze/unfreeze -> gated checkout -> cleaning clears isDirty
      const subjectsRes = await req('GET', '/api/v1/finance/fee-subjects', { token: adminAlphaToken });
      expect(subjectsRes.status).toBe(200);
      const feeSubjId = subjectsRes.json.data[0].id as string;

      const cCreate = await req('POST', '/api/v1/contracts', {
        token: adminAlphaToken,
        body: {
          rentType: 'TENANT_RECEIVABLE',
          businessType: 'WHOLE',
          housingId: room.housingId,
          roomId: room.id,
          counterpartyName: `契约全流程客_${suffix}`,
          counterpartyPhone: '13966667777',
          contractStart: '2026-11-01',
          contractEnd: '2027-04-30',
          rentPrice: '2800.00',
          depositMoney: '2800.00',
          paymentMethodCode: 'quarterly',
          freeRentDays: 3,
          otherFees: [{ feeSubjectId: feeSubjId, amount: '88.00', remark: 'E2E一次性杂费' }],
          generateAllStageBills: true,
        },
      });
      expect(cCreate.status).toBe(201);
      const contractId = cCreate.json.data.id as string;
      expect(cCreate.json.data.rentStages.length).toBeGreaterThanOrEqual(2);

      const cSign = await req('POST', `/api/v1/contracts/${contractId}/sign`, {
        token: adminAlphaToken,
        body: { signMode: 'PAPER_UPLOAD', paperFileUrls: ['https://oss.example.com/e2e-paper.pdf'] },
      });
      expect(cSign.status).toBe(200);
      expect(cSign.json.data.contractStatus).toBe('ACTIVE');

      const cExtend = await req('POST', `/api/v1/contracts/${contractId}/extend`, {
        token: adminAlphaToken,
        body: { newContractEnd: '2027-06-30', extendRentPrice: '2900.00', remark: 'E2E延期', version: cSign.json.data.version },
      });
      expect(cExtend.status).toBe(200);

      const cFreezeOn = await req('POST', `/api/v1/contracts/${contractId}/toggle-freeze`, { token: adminAlphaToken });
      expect(cFreezeOn.status).toBe(200);
      expect(cFreezeOn.json.data.isFrozen).toBe(true);
      const cFreezeOff = await req('POST', `/api/v1/contracts/${contractId}/toggle-freeze`, { token: adminAlphaToken });
      expect(cFreezeOff.status).toBe(200);
      expect(cFreezeOff.json.data.isFrozen).toBe(false);

      const cCheckout = await req('POST', `/api/v1/contracts/${contractId}/checkout`, {
        token: adminAlphaToken,
        body: {
          actualCheckoutDate: '2026-11-22',
          checkoutTypeCode: 'normal_expire',
          refundAccountName: `契约全流程客_${suffix}`,
          adjustments: [{ label: 'E2E门窗清理扣费', direction: 'DEDUCT', amount: '120.00' }],
          version: cFreezeOff.json.data.version,
        },
      });
      expect(cCheckout.status).toBe(200);
      expect(cCheckout.json.data).toMatchObject({
        lifecycleVersion: 2,
        contractStatus: 'CHECKING_OUT',
        allowedActions: { renew: false, exchange: false, sublease: false, extend: false },
      });

      const version = cCheckout.json.data.version;
      for (const [action, body] of [
        ['renew', { newContractEnd: '2028-06-30', newRentPrice: '2800.00' }],
        ['exchange', {
          targetRoomId: DEMO_IDS.roomAlphaJointA, exchangeDate: '2026-11-22',
          newRentPrice: '2800.00', newDepositMoney: '2800.00',
        }],
        ['sublease', { subleaseDate: '2026-11-22', markOnly: true }],
        ['extend', { newContractEnd: '2027-07-31', extendRentPrice: '2800.00' }],
        ['checkout', { actualCheckoutDate: '2026-11-22', checkoutTypeCode: 'normal_expire', bypassApprovalGate: true }],
      ] as const) {
        const blocked = await req('POST', `/api/v1/contracts/${contractId}/${action}`, {
          token: adminAlphaToken,
          body: { ...body, version },
        });
        expect(blocked.status, action).toBe(409);
        expect(blocked.json.error.code, action).toBe('STATE_TRANSITION_INVALID');
      }

      const pendingCoApprovals = await req('GET', '/api/v1/approvals?bizScene=TENANT_CHECKOUT&auditStatus=PENDING', {
        token: adminAlphaToken,
      });
      const coAppr = pendingCoApprovals.json.data.find((a: { bizEntityId: string }) => a.bizEntityId === contractId);
      expect(coAppr).toBeTruthy();
      expect(coAppr.payloadSnapshot.preview.depositHeld).toBe('0.00');
      const approveCo = await req('POST', `/api/v1/approvals/${coAppr.id}/decision`, {
        token: adminAlphaToken,
        body: { decision: 'APPROVE', comment: 'E2E 退房审批通过', version: coAppr.version },
      });
      expect(approveCo.status).toBe(200);

      const closedContract = await req('GET', `/api/v1/contracts/${contractId}`, { token: adminAlphaToken });
      expect(closedContract.json.data.contractStatus).toBe('SETTLED_CLOSED');
      const dirtyRoomCheck = await req('GET', `/api/v1/rooms/${room.id}`, { token: adminAlphaToken });
      expect(dirtyRoomCheck.json.data.leaseState).toBe('VACANT');
      expect(dirtyRoomCheck.json.data.isDirty).toBe(true);

      // Cleaning work order completion automatically clears Room.isDirty
      const cleanWo = await req('POST', '/api/v1/work-orders', {
        token: adminAlphaToken,
        body: {
          storeId: DEMO_IDS.storePudong,
          roomId: room.id,
          kind: 'CLEANING',
          source: 'PC',
          description: `E2E 退房保洁_${suffix}`,
          directEnterRepair: true,
          responsibility: 'COMPANY',
          collectCost: '0.00',
          partsCost: '60.00',
        },
      });
      expect(cleanWo.status).toBe(201);
      let woVer = 1;
      for (const nextStatus of ['DISPATCHED', 'IN_PROGRESS', 'COMPLETED_WAIT_CONFIRM'] as const) {
        const trRes = await req('POST', `/api/v1/work-orders/${cleanWo.json.data.id}/transition`, {
          token: adminAlphaToken,
          body: { nextStatus, version: woVer },
        });
        expect(trRes.status).toBe(200);
        woVer = trRes.json.data.version;
      }
      const cleanRoomCheck = await req('GET', `/api/v1/rooms/${room.id}`, { token: adminAlphaToken });
      expect(cleanRoomCheck.json.data.isDirty).toBe(false);

      for (const rentType of ['LANDLORD_PAYABLE', 'TENANT_RECEIVABLE'] as const) {
        const counterpartyName = `虚构零实付-${rentType}-${suffix}`;
        const date = '2027-08-01';
        const unsigned = await req('POST', '/api/v1/contracts', {
          token: adminAlphaToken,
          body: {
            rentType,
            businessType: 'WHOLE',
            housingId: room.housingId,
            ...(rentType === 'TENANT_RECEIVABLE' ? { roomId: room.id } : {}),
            counterpartyName,
            counterpartyPhone: '00000000000',
            contractStart: date,
            contractEnd: '2028-07-31',
            rentPrice: '1000.00',
            depositMoney: '12000.00',
            paymentMethodCode: 'monthly',
          },
        });
        expect(unsigned.status, rentType).toBe(201);
        expect(unsigned.json.data).toMatchObject({ lifecycleVersion: 2, signStatus: 'PENDING_SIGN' });
        const { id, version: unsignedVersion } = unsigned.json.data;
        const preview = await req('GET', `/api/v1/contracts/${id}/checkout-preview?actualCheckoutDate=${date}`, {
          token: adminAlphaToken,
        });
        expect(preview.status, rentType).toBe(200);
        expect(preview.json.data.depositHeld, rentType).toBe('0.00');

        const checkout = await req('POST', `/api/v1/contracts/${id}/checkout`, {
          token: adminAlphaToken,
          body: { actualCheckoutDate: date, checkoutTypeCode: 'normal_expire', bypassApprovalGate: true, version: unsignedVersion },
        });
        expect(checkout.status, rentType).toBe(200);
        expect(checkout.json.data.contractStatus).toBe('SETTLED_CLOSED');

        const bills = await req(
          'GET',
          `/api/v1/finance/bills?sourceType=CHECKOUT_SETTLEMENT&keyword=${encodeURIComponent(counterpartyName)}`,
          { token: adminAlphaToken },
        );
        expect(bills.status, rentType).toBe(200);
        const settlementBills = bills.json.data.filter((bill: { contractId: string }) => bill.contractId === id);
        if (rentType === 'LANDLORD_PAYABLE') {
          // 口径修正：未付押金不计入欠款，只计已开始租期的未付房租 1000.00；押金实收 0，净额 -1000.00。
          expect(settlementBills).toEqual([
            expect.objectContaining({
              contractId: id,
              sourceType: 'CHECKOUT_SETTLEMENT',
              tradeDirection: 'PAYABLE',
              receivableAmount: '1000.00',
              debtAmount: '1000.00',
              billTerm: '退房结算单',
              isBadDebt: false,
            }),
          ]);
        } else {
          // 租客侧仍是应收：押金 0 − 欠款 13000（含租客欠的未付押金 12000）= -13000，开应收。
          expect(settlementBills).toEqual([
            expect.objectContaining({
              contractId: id,
              sourceType: 'CHECKOUT_SETTLEMENT',
              tradeDirection: 'RECEIVABLE',
              receivableAmount: '13000.00',
              debtAmount: '13000.00',
              billTerm: '退房结算单',
              isBadDebt: false,
            }),
          ]);
        }
      }

      // 5. FINANCE_POLICY (finance_controls) enforcement + AuditTodoAlert + Invoice lifecycle
      const tmpBillRes = await req('POST', '/api/v1/finance/bills', {
        token: adminAlphaToken,
        body: {
          storeId: DEMO_IDS.storePudong,
          roomId: room.id,
          tradeDirection: 'RECEIVABLE',
          sourceType: 'MANUAL_ENTRY',
          counterpartyType: 'TENANT',
          counterpartyName: `财务风控客_${suffix}`,
          tradeDate: '2026-11-22',
          items: [{ feeSubjectId: feeSubjId, itemTradeDate: '2026-11-22', amount: '320.00', costBearingParty: 'TENANT' }],
        },
      });
      expect(tmpBillRes.status).toBe(201);
      const tmpBillId = tmpBillRes.json.data.id as string;
      const tmpBillVer = tmpBillRes.json.data.version as number;

      await putCompanyRule('FINANCE_POLICY', 'finance_controls', {
        ...origFinPayload,
        forbidModifyReceivable: true,
        forbidDirectDeleteFlow: true,
        noUpdateMoney: true,
        directDeleteFinance: false,
      });

      const blockedPatch = await req('PATCH', `/api/v1/finance/bills/${tmpBillId}`, {
        token: adminAlphaToken,
        body: { receivableAmount: '350.00', version: tmpBillVer },
      });
      expect(blockedPatch.status).toBe(409);

      const blockedDel = await req('DELETE', `/api/v1/finance/bills/${tmpBillId}`, {
        token: adminAlphaToken,
        body: { reason: 'E2E风控拦截删除', version: tmpBillVer },
      });
      expect(blockedDel.status).toBe(409);

      await putCompanyRule('FINANCE_POLICY', 'finance_controls', {
        ...origFinPayload,
        forbidModifyReceivable: false,
        forbidDirectDeleteFlow: false,
        noUpdateMoney: false,
        directDeleteFinance: true,
      });

      const okPatch = await req('PATCH', `/api/v1/finance/bills/${tmpBillId}`, {
        token: adminAlphaToken,
        body: { receivableAmount: '350.00', remark: '允许改价审计留痕', version: tmpBillVer },
      });
      expect(okPatch.status).toBe(200);
      const alertsRes = await req('GET', '/api/v1/audit-alerts', { token: adminAlphaToken });
      expect(alertsRes.status).toBe(200);
      expect(alertsRes.json.data.some((al: { alertType: string }) => al.alertType === 'BILL_AMOUNT_MODIFIED')).toBe(true);

      const okDel = await req('DELETE', `/api/v1/finance/bills/${tmpBillId}`, {
        token: adminAlphaToken,
        body: { reason: 'E2E解锁后清理账单', version: okPatch.json.data.version },
      });
      expect(okDel.status).toBe(200);

      // Invoice status transitions (APPLIED -> ISSUED -> RED_OFFSET)
      const invCreate = await req('POST', '/api/v1/finance/invoices', {
        token: adminAlphaToken,
        body: { buyerTitle: `测试开票_${suffix}`, buyerTaxNo: '91310000MA1E2E001', invoiceType: '电子普通发票', invoiceAmount: '500.00' },
      });
      expect(invCreate.status).toBe(201);
      const invIssued = await req('PATCH', `/api/v1/finance/invoices/${invCreate.json.data.id}`, {
        token: adminAlphaToken,
        body: { invoiceStatus: 'ISSUED', invoiceNo: `FP-${suffix}` },
      });
      expect(invIssued.status).toBe(200);
      const invRed = await req('PATCH', `/api/v1/finance/invoices/${invCreate.json.data.id}`, {
        token: adminAlphaToken,
        body: { invoiceStatus: 'RED_OFFSET' },
      });
      expect(invRed.status).toBe(200);

      // 6. IoT utility-rules overnight protection enforcement
      const [nightEnforce, dayEnforce] = await Promise.all([
        req('POST', '/api/v1/iot/utility-rules/enforce', { token: adminAlphaToken, body: { simulatedHour: 22, dryRun: true } }),
        req('POST', '/api/v1/iot/utility-rules/enforce', { token: adminAlphaToken, body: { simulatedHour: 11, dryRun: true } }),
      ]);
      expect(nightEnforce.status).toBe(200);
      expect(dayEnforce.status).toBe(200);

      // 7. SMS Templates + Simulation + Org Cities
      const smsList = await req('GET', '/api/v1/settings/sms-templates', { token: adminAlphaToken });
      expect(smsList.status).toBe(200);
      expect(smsList.json.data.length).toBeGreaterThanOrEqual(3);
      const firstSms = smsList.json.data[0];
      const smsPut = await req('PUT', `/api/v1/settings/sms-templates/${firstSms.templateCode}`, {
        token: adminAlphaToken,
        body: {
          modelName: firstSms.modelName,
          moduleName: firstSms.moduleName,
          triggerMode: firstSms.triggerMode,
          content: firstSms.content,
          isEnabled: firstSms.isEnabled,
        },
      });
      expect(smsPut.status).toBe(200);
      const smsSim = await req('POST', '/api/v1/settings/sms-templates/simulate', {
        token: adminAlphaToken,
        body: { templateCode: firstSms.templateCode, recipientPhone: '13988889999', variables: { tenantName: 'E2E租客' } },
      });
      expect(smsSim.status).toBe(200);
      const citiesRes = await req('GET', '/api/v1/org/cities', { token: adminAlphaToken });
      expect(citiesRes.status).toBe(200);
      expect(citiesRes.json.data.length).toBeGreaterThanOrEqual(1);
    } finally {
      await Promise.all([
        putCompanyRule('AUDIT_GATE', 'contract_gates', origAuditPayload),
        putCompanyRule('FINANCE_POLICY', 'finance_controls', origFinPayload),
      ]);
    }
  });

  it('阶段一 P0：金额兼容、单间回收站、CRM/工单完整 CRUD 与合同两步账单试算', async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();

    // 1. 整数与一位小数金额标准化 + CRM 编辑、跟进记录与删除
    const rhCreate = await req('POST', '/api/v1/crm/reserve-housings', {
      token: adminAlphaToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        businessType: 'WHOLE',
        plateType: 'PRIVATE',
        propertyAddress: `P0储备房源_${suffix}`,
        ownerSurname: '林先生',
        ownerPhone: '13800002222',
        expectedPrice: '1888',
      },
    });
    expect(rhCreate.status).toBe(201);
    expect(rhCreate.json.data.expectedPrice).toBe('1888.00');
    const rhId = rhCreate.json.data.id as string;

    const rhPatch = await req('PATCH', `/api/v1/crm/reserve-housings/${rhId}`, {
      token: adminAlphaToken,
      body: {
        expectedPrice: '1999',
        followUpNow: true,
        followUpNote: '已核对业主底价',
      },
    });
    expect(rhPatch.status).toBe(200);
    expect(rhPatch.json.data.expectedPrice).toBe('1999.00');
    expect(rhPatch.json.data.followUpLogs?.[0]?.content).toBe('已核对业主底价');

    const rhDel = await req('DELETE', `/api/v1/crm/reserve-housings/${rhId}`, {
      token: adminAlphaToken,
    });
    expect(rhDel.status).toBe(204);
    const rhListAfterDel = await req('GET', '/api/v1/crm/reserve-housings', { token: adminAlphaToken });
    expect(rhListAfterDel.status).toBe(200);
    expect(rhListAfterDel.json.data.some((item: { id: string }) => item.id === rhId)).toBe(false);

    const rcCreate = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminAlphaToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        clientSurname: `P0客源_${suffix}`,
        phone: '13900003333',
        minMoney: '1500',
        maxMoney: '2800.5',
        publicOrPrivate: 1,
      },
    });
    expect(rcCreate.status).toBe(201);
    const rcId = rcCreate.json.data.id as string;
    const rcListCreated = await req('GET', '/api/v1/crm/reserve-customers', { token: adminAlphaToken });
    expect(rcListCreated.status).toBe(200);
    const createdRcRow = rcListCreated.json.data.find((item: { id: string }) => item.id === rcId);
    expect(createdRcRow?.minMoney).toBe('1500.00');
    expect(createdRcRow?.maxMoney).toBe('2800.50');

    const rcPatch = await req('PATCH', `/api/v1/crm/reserve-customers/${rcId}`, {
      token: adminAlphaToken,
      body: {
        clientState: 'BOOKED',
        followUpNow: true,
        followUpNote: '预约看房',
      },
    });
    expect(rcPatch.status).toBe(200);
    expect(rcPatch.json.data.clientState).toBe('BOOKED');
    expect(rcPatch.json.data.followUpLogs?.[0]?.content).toBe('预约看房');

    const rcDel = await req('DELETE', `/api/v1/crm/reserve-customers/${rcId}`, {
      token: adminAlphaToken,
    });
    expect(rcDel.status).toBe(204);
    const rcListAfterDel = await req('GET', '/api/v1/crm/reserve-customers', { token: adminAlphaToken });
    expect(rcListAfterDel.status).toBe(200);
    expect(rcListAfterDel.json.data.some((item: { id: string }) => item.id === rcId)).toBe(false);

    // 2. 单间软删 / 恢复 / 彻底删除与房源彻底删除（含 409 引用保护）
    const jointHousing = await req('POST', '/api/v1/housings', {
      token: adminAlphaToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'JOINT',
        houseCode: `P0-J-${suffix}`,
        doorNumber: `P0J-${suffix}`,
        roomCount: 2,
        defaultPricingAmount: '2600',
        ownerFloorPrice: '2000',
      },
    });
    expect(jointHousing.status).toBe(201);
    const jointDetail = await req('GET', `/api/v1/housings/${jointHousing.json.data.id}`, { token: adminAlphaToken });
    expect(jointDetail.status).toBe(200);
    const targetRoomId = jointDetail.json.data.rooms[0].id as string;

    const roomSoftDel = await req('POST', `/api/v1/rooms/${targetRoomId}/soft-delete`, { token: adminAlphaToken });
    expect(roomSoftDel.status).toBe(200);

    const binRooms1 = await req('GET', '/api/v1/recycle-bin/rooms', { token: adminAlphaToken });
    expect(binRooms1.status).toBe(200);
    expect(binRooms1.json.data.some((r: { id: string }) => r.id === targetRoomId)).toBe(true);

    const roomRestore = await req('POST', `/api/v1/recycle-bin/rooms/${targetRoomId}/restore`, { token: adminAlphaToken });
    expect(roomRestore.status).toBe(200);
    const binRooms2 = await req('GET', '/api/v1/recycle-bin/rooms', { token: adminAlphaToken });
    expect(binRooms2.json.data.some((r: { id: string }) => r.id === targetRoomId)).toBe(false);

    const roomSoftDelAgain = await req('POST', `/api/v1/rooms/${targetRoomId}/soft-delete`, { token: adminAlphaToken });
    expect(roomSoftDelAgain.status).toBe(200);
    const roomPurge = await req('DELETE', `/api/v1/recycle-bin/rooms/${targetRoomId}`, { token: adminAlphaToken });
    expect(roomPurge.status).toBe(204);

    const wholePurgeHousing = await req('POST', '/api/v1/housings', {
      token: adminAlphaToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        houseCode: `P0-H-${suffix}`,
        doorNumber: `P0H-${suffix}`,
        roomCount: 1,
        defaultPricingAmount: '3100',
      },
    });
    expect(wholePurgeHousing.status).toBe(201);
    const wholeSoftDel = await req('POST', `/api/v1/housings/${wholePurgeHousing.json.data.id}/soft-delete`, {
      token: adminAlphaToken,
    });
    expect(wholeSoftDel.status).toBe(200);
    const wholePurge = await req('DELETE', `/api/v1/recycle-bin/housings/${wholePurgeHousing.json.data.id}`, {
      token: adminAlphaToken,
    });
    expect(wholePurge.status).toBe(204);

    // Linked WorkOrder -> purge room should return 409
    const guardedHousing = await req('POST', '/api/v1/housings', {
      token: adminAlphaToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        houseCode: `P0-G-${suffix}`,
        doorNumber: `P0G-${suffix}`,
        roomCount: 1,
        defaultPricingAmount: '2900',
      },
    });
    expect(guardedHousing.status).toBe(201);
    const guardedDetail = await req('GET', `/api/v1/housings/${guardedHousing.json.data.id}`, { token: adminAlphaToken });
    const guardedRoomId = guardedDetail.json.data.rooms[0].id as string;

    const linkedWo = await req('POST', '/api/v1/work-orders', {
      token: adminAlphaToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        roomId: guardedRoomId,
        kind: 'REPAIR',
        source: 'PC',
        description: `引用完整性测试工单_${suffix}`,
        directEnterRepair: true,
        responsibility: 'COMPANY',
        collectCost: '0',
        partsCost: '20',
      },
    });
    expect(linkedWo.status).toBe(201);
    const guardedSoftDel = await req('POST', `/api/v1/rooms/${guardedRoomId}/soft-delete`, { token: adminAlphaToken });
    expect(guardedSoftDel.status).toBe(200);
    const guardedPurge = await req('DELETE', `/api/v1/recycle-bin/rooms/${guardedRoomId}`, { token: adminAlphaToken });
    expect(guardedPurge.status).toBe(409);

    // 3. 工单编辑、删除与已入账 409 拦截
    const wo1Create = await req('POST', '/api/v1/work-orders', {
      token: adminAlphaToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        roomId: DEMO_IDS.roomAlphaJointA,
        kind: 'REPAIR',
        source: 'PC',
        description: `P0待修改工单_${suffix}`,
        directEnterRepair: true,
        responsibility: 'TENANT',
        collectCost: '120',
        partsCost: '50.5',
      },
    });
    expect(wo1Create.status).toBe(201);
    const wo1Id = wo1Create.json.data.id as string;
    const woListCreated = await req('GET', '/api/v1/work-orders', { token: adminAlphaToken });
    expect(woListCreated.status).toBe(200);
    const createdWoRow = woListCreated.json.data.find((w: { id: string }) => w.id === wo1Id);
    expect(createdWoRow?.collectCost).toBe('120.00');
    expect(createdWoRow?.partsCost).toBe('50.50');

    const wo1Patch = await req('PATCH', `/api/v1/work-orders/${wo1Id}`, {
      token: adminAlphaToken,
      body: {
        description: '更新描述',
        collectCost: '150',
        version: 1,
      },
    });
    expect(wo1Patch.status).toBe(200);
    expect(wo1Patch.json.data.version).toBe(2);
    expect(wo1Patch.json.data.collectCost).toBe('150.00');

    const wo1Del = await req('DELETE', `/api/v1/work-orders/${wo1Id}`, { token: adminAlphaToken });
    expect(wo1Del.status).toBe(204);
    const woListAfterDel = await req('GET', '/api/v1/work-orders', { token: adminAlphaToken });
    expect(woListAfterDel.status).toBe(200);
    expect(woListAfterDel.json.data.some((w: { id: string }) => w.id === wo1Id)).toBe(false);

    const wo2Create = await req('POST', '/api/v1/work-orders', {
      token: adminAlphaToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        roomId: DEMO_IDS.roomAlphaJointA,
        kind: 'CLEANING',
        source: 'PC',
        description: `P0已入账工单_${suffix}`,
        directEnterRepair: true,
        responsibility: 'TENANT',
        collectCost: '90',
        partsCost: '30',
      },
    });
    expect(wo2Create.status).toBe(201);
    const wo2Id = wo2Create.json.data.id as string;
    const wo2Post = await req('POST', `/api/v1/work-orders/${wo2Id}/post-to-finance`, {
      token: adminAlphaToken,
      body: { tradeDate: '2026-11-23', version: 1 },
    });
    expect(wo2Post.status).toBe(200);
    const wo2DelBlocked = await req('DELETE', `/api/v1/work-orders/${wo2Id}`, { token: adminAlphaToken });
    expect(wo2DelBlocked.status).toBe(409);

    // 4. 合同两步试算 (preview-bills) 与 contractExtrasJson 持久化
    const contractHousing = await req('POST', '/api/v1/housings', {
      token: adminAlphaToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        houseCode: `P0-C-${suffix}`,
        doorNumber: `P0C-${suffix}`,
        roomCount: 1,
        defaultPricingAmount: '2000',
      },
    });
    expect(contractHousing.status).toBe(201);
    const contractHousingDetail = await req('GET', `/api/v1/housings/${contractHousing.json.data.id}`, {
      token: adminAlphaToken,
    });
    const contractRoomId = contractHousingDetail.json.data.rooms[0].id as string;

    const previewRes = await req('POST', '/api/v1/contracts/preview-bills', {
      token: adminAlphaToken,
      body: {
        rentType: 'TENANT_RECEIVABLE',
        housingId: contractHousing.json.data.id,
        roomId: contractRoomId,
        contractStart: '2026-01-01',
        contractEnd: '2027-12-31',
        rentPrice: '2000',
        depositMoney: '2000',
        paymentMethodCode: 'yearly',
        annualEscalationPct: 5,
        generateAllStageBills: true,
      },
    });
    expect(previewRes.status).toBe(200);
    expect(previewRes.json.data.stages.length).toBe(2);
    expect(previewRes.json.data.stages[0].grossRentAmount).toBe('24000.00');
    expect(previewRes.json.data.stages[1].grossRentAmount).toBe('25200.00');

    const cCreateRes = await req('POST', '/api/v1/contracts', {
      token: adminAlphaToken,
      body: {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'PAPER_ARCHIVE',
        housingId: contractHousing.json.data.id,
        roomId: contractRoomId,
        counterpartyName: `年递增租客_${suffix}`,
        counterpartyPhone: '13955556666',
        contractStart: '2026-01-01',
        contractEnd: '2027-12-31',
        rentPrice: '2000',
        depositMoney: '2000',
        paymentMethodCode: 'yearly',
        annualEscalationPct: 5,
        generateAllStageBills: true,
        cohabitants: [{ name: '同住人甲', phone: '13800001111' }],
        meterReadings: { coldWater: '12.5', electricity: '340' },
        remark: '允许养猫',
      },
    });
    expect(cCreateRes.status).toBe(201);

    const cDetailRes = await req('GET', `/api/v1/contracts/${cCreateRes.json.data.id}`, {
      token: adminAlphaToken,
    });
    expect(cDetailRes.status).toBe(200);
    expect(cDetailRes.json.data.contractType).toBe('PAPER_ARCHIVE');
    expect(cDetailRes.json.data.contractExtrasJson).toMatchObject({
      annualEscalationPct: 5,
      cohabitants: [{ name: '同住人甲', phoneMasked: '138****1111' }],
      meterReadings: { coldWater: '12.5', electricity: '340' },
      remark: '允许养猫',
    });
  });

  it('covers Phase 2 QFT parity workflows across Reports, WeChat, HR Attendance, IoT Ops, and Batch Room Pricing', async () => {
    const suffix = randomUUID().slice(0, 6);

    // 1. Reports filtering + 4 Operation Analytics models
    const repSummary = await req(
      'GET',
      `/api/v1/reports/summary?storeId=${DEMO_IDS.storePudong}&businessType=JOINT`,
      { token: adminAlphaToken },
    );
    expect(repSummary.status).toBe(200);
    expect(repSummary.json.data.filters.storeId).toBe(DEMO_IDS.storePudong);
    expect(repSummary.json.data.filterOptions.stores.length).toBeGreaterThanOrEqual(1);

    const analyticsRes = await req('GET', '/api/v1/reports/operation-analytics', {
      token: adminAlphaToken,
    });
    expect(analyticsRes.status).toBe(200);
    expect(analyticsRes.json.data.liability.summary).toHaveProperty('netLiability');
    expect(analyticsRes.json.data.rentSpread.items.length).toBeGreaterThanOrEqual(1);
    expect(analyticsRes.json.data.vacancy.buckets.length).toBe(4);
    expect(analyticsRes.json.data.residualValue.summary).toHaveProperty('netResidualValue');

    // 2. WeChat Config + Payments + Landlord Feedback + House Listings CRUD
    const wxCfgGet = await req('GET', '/api/v1/settings/wechat-config', { token: adminAlphaToken });
    expect(wxCfgGet.status).toBe(200);
    const wxCfgPut = await req('PUT', '/api/v1/settings/wechat-config', {
      token: adminAlphaToken,
      body: {
        ...wxCfgGet.json.data,
        officialAccountName: `明擎智慧测试号_${suffix}`,
        onlinePayOrder: 'UTILITY_FIRST_THEN_RENT',
      },
    });
    expect(wxCfgPut.status).toBe(200);
    const wxCfgVerify = await req('GET', '/api/v1/settings/wechat-config', { token: adminAlphaToken });
    expect(wxCfgVerify.json.data.officialAccountName).toBe(`明擎智慧测试号_${suffix}`);
    expect(wxCfgVerify.json.data.onlinePayOrder).toBe('UTILITY_FIRST_THEN_RENT');

    const wxPayRes = await req('GET', '/api/v1/wechat/payments?channel=WECHAT', {
      token: adminAlphaToken,
    });
    expect(wxPayRes.status).toBe(200);
    expect(wxPayRes.json.data.summary.wechatCount).toBeGreaterThanOrEqual(1);

    const fbCreate = await req('POST', '/api/v1/wechat/landlord-feedbacks', {
      token: adminAlphaToken,
      body: {
        housingId: DEMO_IDS.housingAlphaJoint,
        landlordName: `业主测试_${suffix}`,
        landlordPhone: '13911112222',
        category: 'SETTLEMENT',
        content: '核对本月委托代付净额结算周期',
      },
    });
    expect(fbCreate.status).toBe(201);
    const fbId = fbCreate.json.data.id as string;

    const fbReply = await req('POST', `/api/v1/wechat/landlord-feedbacks/${fbId}/reply`, {
      token: adminAlphaToken,
      body: { replyText: '已安排财务于本月15日前完成对账打款', status: 'REPLIED' },
    });
    expect(fbReply.status).toBe(200);
    expect(fbReply.json.data.status).toBe('REPLIED');

    const fbList = await req('GET', '/api/v1/wechat/landlord-feedbacks?status=REPLIED', {
      token: adminAlphaToken,
    });
    expect(fbList.status).toBe(200);
    expect(fbList.json.data.some((f: { id: string }) => f.id === fbId)).toBe(true);

    const fbDel = await req('DELETE', `/api/v1/wechat/landlord-feedbacks/${fbId}`, {
      token: adminAlphaToken,
    });
    expect(fbDel.status).toBe(204);

    const listCreate = await req('POST', '/api/v1/wechat/listings', {
      token: adminAlphaToken,
      body: {
        roomId: DEMO_IDS.roomAlphaWhole1,
        title: `精装整租测试房源_${suffix}`,
        listedPrice: '4900',
        channels: ['WECHAT', 'XIANYU'],
        highlights: '南北通透,近地铁',
        publishStatus: 'PUBLISHED',
      },
    });
    expect(listCreate.status).toBe(201);
    const listingId = listCreate.json.data.id as string;

    const listPatch = await req('PATCH', `/api/v1/wechat/listings/${listingId}`, {
      token: adminAlphaToken,
      body: { publishStatus: 'UNLISTED', listedPrice: '4750' },
    });
    expect(listPatch.status).toBe(200);
    expect(listPatch.json.data.publishStatus).toBe('UNLISTED');
    expect(listPatch.json.data.promoLogs.length).toBeGreaterThanOrEqual(2);

    const listDel = await req('DELETE', `/api/v1/wechat/listings/${listingId}`, {
      token: adminAlphaToken,
    });
    expect(listDel.status).toBe(204);

    // 3. HR Attendance Rules + Clock-In/Out + Fix + Monthly Dashboard
    const rulePut = await req('PUT', '/api/v1/hr/attendance/rules', {
      token: adminAlphaToken,
      body: {
        workStartTime: '09:30',
        workEndTime: '18:30',
        graceMinutes: 15,
        allowAppGps: true,
        allowQrScan: true,
        allowFieldCheckin: true,
      },
    });
    expect(rulePut.status).toBe(200);

    const clockInRes = await req('POST', '/api/v1/hr/attendance/clock', {
      token: adminAlphaToken,
      body: {
        action: 'CLOCK_IN',
        workDate: '2026-11-28',
        clockInMode: 'APP_GPS',
        location: '外勤带看-广兰路测试点',
        remark: `E2E外勤_${suffix}`,
      },
    });
    expect(clockInRes.status).toBe(200);
    expect(clockInRes.json.data.status).toBe('FIELD_WORK');
    const attId = clockInRes.json.data.id as string;

    const clockOutRes = await req('POST', '/api/v1/hr/attendance/clock', {
      token: adminAlphaToken,
      body: {
        action: 'CLOCK_OUT',
        workDate: '2026-11-28',
        clockInMode: 'APP_GPS',
        location: '浦东示范门店',
      },
    });
    expect(clockOutRes.status).toBe(200);

    const fixAtt = await req('PATCH', `/api/v1/hr/attendance/${attId}`, {
      token: adminAlphaToken,
      body: { status: 'NORMAL', lateMinutes: 0, workHours: '8.50', remark: '确认全天正常工作' },
    });
    expect(fixAtt.status).toBe(200);
    expect(fixAtt.json.data.workHours).toBe('8.50');

    const attDash = await req('GET', '/api/v1/hr/attendance?month=2026-11', {
      token: adminAlphaToken,
    });
    expect(attDash.status).toBe(200);
    expect(attDash.json.data.monthlySummary.length).toBeGreaterThanOrEqual(1);
    expect(attDash.json.data.todayOverview).toHaveProperty('totalStaff');

    // 4. IoT Meter Deep Ops (Update Price, Batch Bind, Recharge With Bill, Meter Records)
    const meterList = await req('GET', '/api/v1/iot/devices?deviceType=ELECTRICITY_METER&keyword=ELEC', {
      token: adminAlphaToken,
    });
    expect(meterList.status).toBe(200);
    expect(meterList.json.data.length).toBeGreaterThanOrEqual(1);
    const targetMeterId = meterList.json.data[0].id as string;

    const vendorList = await req('GET', '/api/v1/iot/vendor-accounts', { token: adminAlphaToken });
    const elecVendor = vendorList.json.data.find((v: { brandNo: string }) => v.brandNo === '10003') || vendorList.json.data[0];

    const patchMeter = await req('PATCH', `/api/v1/iot/devices/${targetMeterId}`, {
      token: adminAlphaToken,
      body: { unitPrice: '0.9200', payModel: 'PREPAID' },
    });
    expect(patchMeter.status).toBe(200);
    expect(patchMeter.json.data.unitPrice).toBe('0.9200');

    const batchBind = await req('POST', '/api/v1/iot/devices/batch-bind', {
      token: adminAlphaToken,
      body: {
        vendorAccountId: elecVendor.id,
        deviceType: 'ELECTRICITY_METER',
        payModel: 'PREPAID',
        unitPrice: '0.8500',
        items: [
          { deviceSerialNo: `E2E-B1-${suffix}`, deviceName: '批量测试表1' },
          { deviceSerialNo: `E2E-B2-${suffix}`, deviceName: '批量测试表2' },
        ],
      },
    });
    expect(batchBind.status).toBe(201);
    expect(batchBind.json.data.createdCount).toBe(2);
    for (const createdDev of batchBind.json.data.items as Array<{ id: string }>) {
      const delDev = await req('DELETE', `/api/v1/iot/devices/${createdDev.id}`, { token: adminAlphaToken });
      expect(delDev.status).toBe(200);
    }

    const rechargeBill = await req('POST', `/api/v1/iot/devices/${targetMeterId}/records`, {
      token: adminAlphaToken,
      body: {
        eventType: 'RECHARGE',
        amountYuan: '92.00',
        generateBill: true,
        remark: `E2E购电充值_${suffix}`,
      },
    });
    expect(rechargeBill.status).toBe(201);
    expect(rechargeBill.json.data.generatedBill?.billCode).toMatch(/^ZD-SD-/);

    const meterRecs = await req('GET', `/api/v1/iot/devices/${targetMeterId}/records`, {
      token: adminAlphaToken,
    });
    expect(meterRecs.status).toBe(200);
    const recTypes = (meterRecs.json.data as Array<{ eventType: string }>).map((r) => r.eventType);
    expect(recTypes).toContain('PRICE_CHANGE');
    expect(recTypes).toContain('RECHARGE');

    // 5. Property Advanced Filter + Batch Pricing + Room Detail Meter & Audit Logs
    const roomFilterRes = await req('GET', '/api/v1/rooms?minPrice=1000&maxPrice=9000&pageSize=10', {
      token: adminAlphaToken,
    });
    expect(roomFilterRes.status).toBe(200);
    expect(roomFilterRes.json.data.length).toBeGreaterThanOrEqual(2);
    const twoRoomIds = (roomFilterRes.json.data as Array<{ id: string }>).slice(0, 2).map((r) => r.id);

    const batchPricing = await req('POST', '/api/v1/rooms/batch-pricing', {
      token: adminAlphaToken,
      body: { roomIds: twoRoomIds, mode: 'DELTA_AMOUNT', value: '100.00' },
    });
    expect(batchPricing.status).toBe(200);
    expect(batchPricing.json.data.updatedCount).toBe(2);
    expect(
      Number(batchPricing.json.data.items[0].afterPrice) - Number(batchPricing.json.data.items[0].beforePrice),
    ).toBeCloseTo(100, 2);

    const detailLogsRes = await req('GET', `/api/v1/rooms/${twoRoomIds[0]}`, {
      token: adminAlphaToken,
    });
    expect(detailLogsRes.status).toBe(200);
    expect(Array.isArray(detailLogsRes.json.data.recentMeterRecords)).toBe(true);
    expect(
      (detailLogsRes.json.data.recentAuditLogs as Array<{ actionCode: string }>).some(
        (l) => l.actionCode === 'ROOM_BATCH_PRICING',
      ),
    ).toBe(true);
  });

  it('supports Room 360° profile, media upload/reorder/QR binary serving, follow-ups, memos and room info updates', async () => {
    const roomsListRes = await req('GET', '/api/v1/rooms?pageSize=20', { token: adminAlphaToken });
    expect(roomsListRes.status).toBe(200);
    const roomsList = roomsListRes.json.data as Array<{ id: string }>;
    expect(roomsList.length).toBeGreaterThanOrEqual(1);

    // Find a room (preferably one with seeded media photos)
    let targetRoomId = roomsList[0].id;
    let initialProfile: Record<string, unknown> | null = null;
    for (const candidate of roomsList.slice(0, 6)) {
      const pRes = await req('GET', `/api/v1/rooms/${candidate.id}/profile`, { token: adminAlphaToken });
      expect(pRes.status).toBe(200);
      if (!initialProfile) initialProfile = pRes.json.data;
      if ((pRes.json.data.media?.photos?.length ?? 0) >= 1) {
        targetRoomId = candidate.id;
        initialProfile = pRes.json.data;
        break;
      }
    }
    expect(initialProfile).toBeTruthy();
    const profileObj = initialProfile as {
      room: { version: number; pricingAmount: string };
      media: { photos: Array<{ id: string; url: string }> };
      landlordInfo: { houseCode: string };
      hardwareFlags: Record<string, boolean>;
    };
    expect(profileObj.landlordInfo.houseCode).toBeTruthy();
    expect(typeof profileObj.hardwareFlags.hasLock).toBe('boolean');

    // If seeded demo SVG exists, verify public SVG fetch works
    if (profileObj.media.photos.length > 0) {
      const demoMediaRes = await app.inject({ method: 'GET', url: profileObj.media.photos[0].url });
      expect(demoMediaRes.statusCode).toBe(200);
      expect(demoMediaRes.rawPayload.length).toBeGreaterThan(100);
    }

    // 1. Update extended room info & pricing
    const updateInfoRes = await req('PATCH', `/api/v1/rooms/${targetRoomId}`, {
      token: adminAlphaToken,
      body: {
        insideAreaSqm: '26.80',
        orientation: '朝南',
        floorNumber: 12,
        roomTypeName: '飘窗独立主卧',
        hasBalcony: true,
        houseTags: ['近地铁', '民水民电'],
        lowPriceAmount: '2500.00',
        version: profileObj.room.version,
      },
    });
    expect(updateInfoRes.status).toBe(200);

    const verifyInfoRes = await req('GET', `/api/v1/rooms/${targetRoomId}/profile`, { token: adminAlphaToken });
    expect(verifyInfoRes.status).toBe(200);
    expect(verifyInfoRes.json.data.room.insideAreaSqm).toBe('26.80');
    expect(verifyInfoRes.json.data.room.orientation).toBe('朝南');
    expect(verifyInfoRes.json.data.room.floorNumber).toBe(12);
    expect(verifyInfoRes.json.data.room.roomTypeName).toBe('飘窗独立主卧');
    expect(verifyInfoRes.json.data.room.hasBalcony).toBe(true);
    expect(verifyInfoRes.json.data.room.houseTags).toEqual(['近地铁', '民水民电']);

    // 2. Upload PNG media + public binary fetch + PATCH spaceTag/isCover + reorder + DELETE
    const pngBase64 =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const uploadRes1 = await req('POST', `/api/v1/rooms/${targetRoomId}/media`, {
      token: adminAlphaToken,
      body: {
        mediaCategory: 'PHOTO',
        spaceTag: '卧室',
        fileName: 'e2e-test-1.png',
        mimeType: 'image/png',
        dataBase64: pngBase64,
      },
    });
    expect(uploadRes1.status).toBe(201);
    const media1 = uploadRes1.json.data as { id: string; url: string };
    expect(media1.url).toMatch(/^\/api\/v1\/media\/files\//);

    const rawBinaryRes = await app.inject({ method: 'GET', url: media1.url });
    expect(rawBinaryRes.statusCode).toBe(200);
    expect(String(rawBinaryRes.headers['content-type'])).toContain('image/png');
    expect(rawBinaryRes.rawPayload.length).toBeGreaterThan(0);

    const patchMediaRes = await req('PATCH', `/api/v1/rooms/${targetRoomId}/media/${media1.id}`, {
      token: adminAlphaToken,
      body: { spaceTag: '客厅', isCover: true },
    });
    expect(patchMediaRes.status).toBe(200);
    expect(patchMediaRes.json.data.spaceTag).toBe('客厅');
    expect(patchMediaRes.json.data.isCover).toBe(true);

    const afterUploadProfile = await req('GET', `/api/v1/rooms/${targetRoomId}/profile`, { token: adminAlphaToken });
    const photoIds = (afterUploadProfile.json.data.media.photos as Array<{ id: string }>).map((p) => p.id);
    expect(photoIds).toContain(media1.id);

    const reorderRes = await req('PATCH', `/api/v1/rooms/${targetRoomId}/media/reorder`, {
      token: adminAlphaToken,
      body: { mediaCategory: 'PHOTO', orderedIds: [...photoIds].reverse() },
    });
    expect(reorderRes.status).toBe(200);

    // 3. QR upload session + public upload + cleanup
    const qrTokenRes = await req('POST', `/api/v1/rooms/${targetRoomId}/media/qr-token`, {
      token: adminAlphaToken,
    });
    expect(qrTokenRes.status).toBe(200);
    const qrToken = qrTokenRes.json.data.token as string;
    expect(qrTokenRes.json.data.uploadPath).toContain('/mobile-upload?token=');

    const qrSessionRes = await req('GET', `/api/v1/media/qr-session/${encodeURIComponent(qrToken)}`);
    expect(qrSessionRes.status).toBe(200);
    expect(qrSessionRes.json.data.roomId).toBe(targetRoomId);

    const qrUploadRes = await req('POST', `/api/v1/media/qr-upload/${encodeURIComponent(qrToken)}`, {
      body: {
        mediaCategory: 'PHOTO',
        spaceTag: '阳台',
        fileName: 'qr-mobile.png',
        mimeType: 'image/png',
        dataBase64: pngBase64,
      },
    });
    expect(qrUploadRes.status).toBe(201);
    const qrUploadedId = qrUploadRes.json.data.id as string;

    expect((await req('DELETE', `/api/v1/rooms/${targetRoomId}/media/${media1.id}`, { token: adminAlphaToken })).status).toBe(204);
    expect((await req('DELETE', `/api/v1/rooms/${targetRoomId}/media/${qrUploadedId}`, { token: adminAlphaToken })).status).toBe(204);

    // 4. Follow-up & Memo CRUD
    const createFollowRes = await req('POST', `/api/v1/rooms/${targetRoomId}/follow-ups`, {
      token: adminAlphaToken,
      body: { followType: 'TENANT_COMM', content: 'E2E 自动化跟进记录测试' },
    });
    expect(createFollowRes.status).toBe(201);
    const followId = createFollowRes.json.data.id as string;

    const createMemoRes = await req('POST', `/api/v1/rooms/${targetRoomId}/memos`, {
      token: adminAlphaToken,
      body: {
        title: 'E2E 交割核查提醒',
        content: '检查门锁与电表余额',
        remindAt: new Date(Date.now() + 3600_000).toISOString(),
        priority: 'HIGH',
      },
    });
    expect(createMemoRes.status).toBe(201);
    const memoId = createMemoRes.json.data.id as string;

    const patchMemoRes = await req('PATCH', `/api/v1/rooms/${targetRoomId}/memos/${memoId}`, {
      token: adminAlphaToken,
      body: { isCompleted: true },
    });
    expect(patchMemoRes.status).toBe(200);
    expect(patchMemoRes.json.data.isCompleted).toBe(true);

    const delFollowRes = await req('DELETE', `/api/v1/rooms/${targetRoomId}/follow-ups/${followId}`, {
      token: adminAlphaToken,
    });
    expect(delFollowRes.status).toBe(204);

    const delMemoRes = await req('DELETE', `/api/v1/rooms/${targetRoomId}/memos/${memoId}`, {
      token: adminAlphaToken,
    });
    expect(delMemoRes.status).toBe(204);
  });

  it('exports QFT-parity Excel workbooks and imports bills, flow remarks, and payouts', async () => {
    const parseWorkbook = (buf: Buffer) => {
      const wb = XLSX.read(buf, { type: 'buffer' });
      const firstSheet = wb.SheetNames[0];
      const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets[firstSheet], { header: 1, defval: '' });
      return { wb, firstSheet, rows };
    };

    const subjectsRes = await req('GET', '/api/v1/finance/fee-subjects', { token: adminAlphaToken });
    expect(subjectsRes.status).toBe(200);
    const rentSubjectId = (subjectsRes.json.data as Array<{ id: string }>)[0].id;

    // 1. Extended manual bill entry with address snapshot, period dates & immediate settlement
    const createRecvRes = await req('POST', '/api/v1/finance/bills', {
      token: adminAlphaToken,
      headers: { 'x-idempotency-key': `e2e-manual-recv-${randomUUID()}` },
      body: {
        storeId: DEMO_IDS.storePudong,
        tradeDirection: 'RECEIVABLE',
        sourceType: 'MANUAL_ENTRY',
        counterpartyType: 'OTHER',
        counterpartyName: 'E2E同数测试对象',
        propertyAddressSnapshot: 'E2E星光公寓 2栋101室',
        billPeriodStart: '2026-11-23',
        billPeriodEnd: '2026-12-22',
        tradeDate: '2026-11-23',
        settleImmediately: true,
        paymentMethodCode: 'wechat_pay',
        items: [
          {
            feeSubjectId: rentSubjectId,
            itemTradeDate: '2026-11-23',
            amount: '188.00',
            costBearingParty: 'TENANT',
            remark: 'E2E立即平账记账',
          },
        ],
      },
    });
    expect([200, 201]).toContain(createRecvRes.status);
    expect(createRecvRes.json.data.billStatus).toBe('SETTLED');
    expect(createRecvRes.json.data.debtAmount).toBe('0.00');

    // Also create a settled PAYABLE bill so a payable flow exists for payout Excel import
    const createPayRes = await req('POST', '/api/v1/finance/bills', {
      token: adminAlphaToken,
      headers: { 'x-idempotency-key': `e2e-manual-pay-${randomUUID()}` },
      body: {
        storeId: DEMO_IDS.storePudong,
        tradeDirection: 'PAYABLE',
        sourceType: 'MANUAL_ENTRY',
        counterpartyType: 'LANDLORD',
        counterpartyName: 'E2E代付测试房东',
        propertyAddressSnapshot: 'E2E星光公寓 2栋102室',
        billPeriodStart: '2026-11-23',
        billPeriodEnd: '2026-12-22',
        tradeDate: '2026-11-23',
        settleImmediately: true,
        paymentMethodCode: 'bank_transfer',
        items: [
          {
            feeSubjectId: rentSubjectId,
            itemTradeDate: '2026-11-23',
            amount: '500.00',
            costBearingParty: 'COMPANY',
            remark: 'E2E代付前置应付流水',
          },
        ],
      },
    });
    expect([200, 201]).toContain(createPayRes.status);

    // 2. Verify all Excel export endpoints against exact QFT sheet name & headers
    const billsSummaryBin = await reqBinary('/api/v1/finance/bills/export?viewMode=summary', adminAlphaToken);
    expect(billsSummaryBin.status).toBe(200);
    const billsSummaryParsed = parseWorkbook(billsSummaryBin.buffer);
    expect(billsSummaryParsed.firstSheet).toBe('第1页');
    expect(billsSummaryParsed.rows[0]).toEqual(QFT_BILLS_SUMMARY_HEADERS);
    expect(billsSummaryParsed.rows[0]).toHaveLength(30);
    expect(billsSummaryParsed.rows.some((r) => String(r[6]) === 'E2E同数测试对象' && Number(r[15]) === 188)).toBe(true);

    const billsItemsBin = await reqBinary('/api/v1/finance/bills/export?viewMode=items', adminAlphaToken);
    expect(billsItemsBin.status).toBe(200);
    const billsItemsParsed = parseWorkbook(billsItemsBin.buffer);
    expect(billsItemsParsed.firstSheet).toBe('第1页');
    expect(billsItemsParsed.rows[0]).toEqual(QFT_BILLS_ITEMS_HEADERS);
    expect(billsItemsParsed.rows[0]).toHaveLength(32);

    const flowsSummaryBin = await reqBinary('/api/v1/finance/flows/export?viewMode=summary', adminAlphaToken);
    expect(flowsSummaryBin.status).toBe(200);
    const flowsSummaryParsed = parseWorkbook(flowsSummaryBin.buffer);
    expect(flowsSummaryParsed.firstSheet).toBe('第1页');
    expect(flowsSummaryParsed.rows[0]).toEqual(QFT_FLOWS_SUMMARY_HEADERS);
    expect(flowsSummaryParsed.rows[0]).toHaveLength(30);

    const flowsItemsBin = await reqBinary('/api/v1/finance/flows/export?viewMode=items', adminAlphaToken);
    expect(flowsItemsBin.status).toBe(200);
    const flowsItemsParsed = parseWorkbook(flowsItemsBin.buffer);
    expect(flowsItemsParsed.firstSheet).toBe('第1页');
    expect(flowsItemsParsed.rows[0]).toEqual(QFT_FLOWS_ITEMS_HEADERS);
    expect(flowsItemsParsed.rows[0]).toHaveLength(36);

    for (const url of [
      '/api/v1/finance/arrears/export',
      '/api/v1/finance/plan/export',
      '/api/v1/finance/payouts/export',
    ]) {
      const bin = await reqBinary(url, adminAlphaToken);
      expect(bin.status).toBe(200);
      const parsed = parseWorkbook(bin.buffer);
      expect(parsed.firstSheet).toBe('第1页');
      expect(parsed.rows[0].length).toBeGreaterThanOrEqual(6);
    }

    const expectedTenantContractHeaders = [
      '店面',
      '合同状态',
      '合同类别',
      '合同种类',
      '合同类型',
      '合同性质',
      '房源地址',
      '租客姓名',
      '租客电话',
      '合同期限',
      '租金',
      '押金',
      '业务员',
      '生成日期',
      '签约日期',
      '业务类型',
    ];
    const tenantContractBin = await reqBinary('/api/v1/contracts/export?rentType=TENANT_RECEIVABLE', adminAlphaToken);
    expect(tenantContractBin.status).toBe(200);
    const tenantContractParsed = parseWorkbook(tenantContractBin.buffer);
    expect(tenantContractParsed.firstSheet).toBe('第1页');
    expect(tenantContractParsed.rows[0]).toEqual(expectedTenantContractHeaders);
    expect(tenantContractParsed.rows[0]).toHaveLength(16);

    const expectedLandlordContractHeaders = [
      '店面',
      '合同状态',
      '合同种类',
      '合同类型',
      '合同性质',
      '房源地址',
      '房东姓名',
      '房东电话',
      '合同期限',
      '租金',
      '押金',
      '业务员',
      '生成日期',
      '签约日期',
      '业务类型',
    ];
    const landlordContractBin = await reqBinary('/api/v1/contracts/export?rentType=LANDLORD_PAYABLE', adminAlphaToken);
    expect(landlordContractBin.status).toBe(200);
    const landlordContractParsed = parseWorkbook(landlordContractBin.buffer);
    expect(landlordContractParsed.firstSheet).toBe('第1页');
    expect(landlordContractParsed.rows[0]).toEqual(expectedLandlordContractHeaders);
    expect(landlordContractParsed.rows[0]).toHaveLength(15);

    // 3. Round-trip Bills Import Template -> Import Bills -> Verify Export
    const billTplBin = await reqBinary('/api/v1/finance/bills/import-template', adminAlphaToken);
    expect(billTplBin.status).toBe(200);
    const billTplParsed = parseWorkbook(billTplBin.buffer);
    expect(billTplParsed.firstSheet).toBe('第1页');
    const billImportWb = XLSX.utils.book_new();
    const billImportSheet = XLSX.utils.aoa_to_sheet([
      billTplParsed.rows[0],
      ['', '其他', '其他', 'E2E导入公馆 808', 'E2E批量导入租客', '应收', '租金', '2026-11-23', '2026-11-23', '2026-12-22', 266.0, '未收付', '微信', 'E2E模板导入测试'],
    ]);
    XLSX.utils.book_append_sheet(billImportWb, billImportSheet, '第1页');
    const billImportBuf = XLSX.write(billImportWb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const importBillsRes = await req('POST', '/api/v1/finance/bills/import', {
      token: adminAlphaToken,
      body: {
        fileName: 'e2e-bills-import.xlsx',
        dataBase64: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${billImportBuf.toString('base64')}`,
      },
    });
    expect([200, 201]).toContain(importBillsRes.status);
    expect(importBillsRes.json.data.successCount).toBe(1);
    expect(importBillsRes.json.data.failedCount).toBe(0);

    const importedCheckBin = await reqBinary(
      `/api/v1/finance/bills/export?viewMode=summary&keyword=${encodeURIComponent('E2E批量导入租客')}`,
      adminAlphaToken,
    );
    expect(importedCheckBin.status).toBe(200);
    const importedCheckRows = parseWorkbook(importedCheckBin.buffer).rows;
    expect(importedCheckRows.some((r) => String(r[6]) === 'E2E批量导入租客' && Number(r[15]) === 266)).toBe(true);

    // 4. Flow Remarks Import -> Verify in Flows Export
    const flowsListRes = await req('GET', '/api/v1/finance/flows?pageSize=20', { token: adminAlphaToken });
    expect(flowsListRes.status).toBe(200);
    const allFlows = flowsListRes.json.data as Array<{ id: string; serialNumber: string; tradeDirection: string }>;
    expect(allFlows.length).toBeGreaterThan(0);
    const targetFlow = allFlows[0];

    const remarkWb = XLSX.utils.book_new();
    const remarkSheet = XLSX.utils.aoa_to_sheet([
      ['财务流水号', '备注'],
      [targetFlow.serialNumber, 'E2E流水备注对齐'],
    ]);
    XLSX.utils.book_append_sheet(remarkWb, remarkSheet, '第1页');
    const remarkBuf = XLSX.write(remarkWb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const remarkImportRes = await req('POST', '/api/v1/finance/flows/import-remarks', {
      token: adminAlphaToken,
      body: {
        fileName: 'e2e-flow-remarks.xlsx',
        dataBase64: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${remarkBuf.toString('base64')}`,
      },
    });
    expect([200, 201]).toContain(remarkImportRes.status);
    expect(remarkImportRes.json.data.updatedCount).toBe(1);
    expect(remarkImportRes.json.data.notFoundSerials).toEqual([]);

    const flowsAfterRemarkBin = await reqBinary('/api/v1/finance/flows/export?viewMode=summary', adminAlphaToken);
    const flowsAfterRemarkRows = parseWorkbook(flowsAfterRemarkBin.buffer).rows;
    const remarkRow = flowsAfterRemarkRows.find((r) => String(r[0]) === targetFlow.serialNumber);
    expect(remarkRow?.[25]).toBe('E2E流水备注对齐');

    // 5. Payouts Import Template + Batch Import
    const payoutTplBin = await reqBinary('/api/v1/finance/payouts/import-template', adminAlphaToken);
    expect(payoutTplBin.status).toBe(200);
    const payoutTplParsed = parseWorkbook(payoutTplBin.buffer);
    expect(payoutTplParsed.firstSheet).toBe('第1页');

    const walletsRes = await req('GET', '/api/v1/finance/wallets', { token: adminAlphaToken });
    expect(walletsRes.status).toBe(200);
    const walletsList = walletsRes.json.data as Array<{ id: string; walletName: string }>;
    expect(walletsList.length).toBeGreaterThan(0);

    const payableFlow = allFlows.find((f) => f.tradeDirection === 'PAYABLE') || targetFlow;
    const payoutImportWb = XLSX.utils.book_new();
    const payoutImportSheet = XLSX.utils.aoa_to_sheet([
      payoutTplParsed.rows[0],
      [payableFlow.serialNumber, walletsList[0].walletName, 500.0, 2.5, 1.5, 'E2E代付房东', '招商银行', '6225880100001234'],
    ]);
    XLSX.utils.book_append_sheet(payoutImportWb, payoutImportSheet, '第1页');
    const payoutImportBuf = XLSX.write(payoutImportWb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const payoutImportRes = await req('POST', '/api/v1/finance/payouts/import', {
      token: adminAlphaToken,
      body: {
        fileName: 'e2e-payouts-import.xlsx',
        dataBase64: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${payoutImportBuf.toString('base64')}`,
      },
    });
    expect([200, 201]).toContain(payoutImportRes.status);
    expect(payoutImportRes.json.data.successCount).toBe(1);
    expect(payoutImportRes.json.data.failedCount).toBe(0);
  });

  it('supports QFT 1:1 workbench overview, custom views, 5-tab home settings, and RLS-isolated announcements', async () => {
    // 1. Overview across boss / finance / sales roles & dynamic futureRecvDays
    for (const role of ['boss', 'finance', 'sales'] as const) {
      const ov = await req('GET', `/api/v1/workbench/overview?role=${role}&futureRecvDays=15&futurePayDays=7`, {
        token: adminAlphaToken,
      });
      expect(ov.status).toBe(200);
      expect(ov.json.data.meta.role).toBe(role);
      expect(ov.json.data.meta.futureRecvDays).toBe(15);
      expect(ov.json.data.kpis).toBeDefined();
      expect(ov.json.data.housingOverview.validCount).toBeGreaterThanOrEqual(0);
      expect(ov.json.data.performance.last6MonthsOut.byContractStart).toHaveLength(6);
      expect(ov.json.data.performance.last12MonthsOut.byContractStart).toHaveLength(12);
      expect(ov.json.data.smartDevices.SMART_LOCK).toBeDefined();
      expect(ov.json.data.smartDevices.ELECTRICITY_METER).toBeDefined();
      expect(ov.json.data.financeAnalytics.future4MonthsRecv).toHaveLength(4);
      expect(ov.json.data.financeAnalytics.reminderLists).toBeDefined();
      expect(ov.json.data.todos).toBeDefined();
    }

    // 2. Custom views CRUD
    const createViewRes = await req('POST', '/api/v1/workbench/views', {
      token: adminAlphaToken,
      body: {
        viewName: 'E2E定制巡检视图',
        roleType: 'boss',
        scope: 'COMPANY',
        selectedCardIds: ['kpi_due_recv', 'housing_overview', 'my_todos'],
        cardOrder: ['kpi_due_recv', 'housing_overview', 'my_todos'],
        futureRecvDays: 15,
        futurePayDays: 7,
      },
    });
    expect(createViewRes.status).toBe(201);
    const createdViewId = createViewRes.json.data.id as string;

    const updateViewRes = await req('PUT', `/api/v1/workbench/views/${createdViewId}`, {
      token: adminAlphaToken,
      body: {
        viewName: 'E2E定制巡检视图-已更新',
        roleType: 'finance',
        scope: 'COMPANY',
        selectedCardIds: ['kpi_due_recv', 'month_recv_pay'],
        cardOrder: ['kpi_due_recv', 'month_recv_pay'],
        futureRecvDays: 30,
        futurePayDays: 15,
      },
    });
    expect(updateViewRes.status).toBe(200);
    expect(updateViewRes.json.data.futureRecvDays).toBe(30);

    const listViewsRes = await req('GET', '/api/v1/workbench/views', { token: adminAlphaToken });
    expect(listViewsRes.status).toBe(200);
    expect((listViewsRes.json.data as Array<{ id: string }>).some((v) => v.id === createdViewId)).toBe(true);

    const delViewRes = await req('DELETE', `/api/v1/workbench/views/${createdViewId}`, { token: adminAlphaToken });
    expect(delViewRes.status).toBe(200);

    // 3. 5-tab Homepage Settings save & readback
    const hsGetBefore = await req('GET', '/api/v1/workbench/home-settings', { token: adminAlphaToken });
    expect(hsGetBefore.status).toBe(200);
    expect(Array.isArray(hsGetBefore.json.data.positions)).toBe(true);
    const firstPosId = (hsGetBefore.json.data.positions as Array<{ id: string }>)[0]?.id;

    await withHomeSettingsRestore(async () => {
      const hsSave = await req('PUT', '/api/v1/workbench/home-settings', {
        token: adminAlphaToken,
        body: {
          financeReminderEnabled: true,
          financeReminderPositionIds: firstPosId ? [firstPosId] : [],
          vacancyReminderEnabled: true,
          vacancyReminderPositionIds: [],
          lockScreenEnabled: false,
          lockScreenCountdownSec: 900,
          forceTodoPopupEnabled: false,
          bossDataScope: 'ALL',
          financeDataScope: 'VISIBLE_ROOMS',
          salesStatsModes: ['BY_BUTLER', 'SELF_OUT'],
          salesSeeAllExpiring: true,
        },
      });
      expect(hsSave.status).toBe(200);

      const hsGetAfter = await req('GET', '/api/v1/workbench/home-settings', { token: adminAlphaToken });
      expect(hsGetAfter.status).toBe(200);
      expect(hsGetAfter.json.data.settings.financeReminderEnabled).toBe(true);
      expect(hsGetAfter.json.data.settings.lockScreenCountdownSec).toBe(900);
      expect(hsGetAfter.json.data.settings.financeDataScope).toBe('VISIBLE_ROOMS');
    }, async () => {
      // 在切换企业前还原；未保存过时，GET 返回的快照就是完整产品默认值。
      const hsRestore = await req('PUT', '/api/v1/workbench/home-settings', {
        token: adminAlphaToken,
        body: hsGetBefore.json.data.settings,
      });
      expect(hsRestore.status, '还原工作台首页设置失败').toBe(200);

      const hsGetRestored = await req('GET', '/api/v1/workbench/home-settings', { token: adminAlphaToken });
      expect(hsGetRestored.status).toBe(200);
      expect(hsGetRestored.json.data.settings).toStrictEqual(hsGetBefore.json.data.settings);
    });

    // 4. System Announcements CRUD + Cross-tenant RLS isolation
    const annCreate = await req('POST', '/api/v1/workbench/announcements', {
      token: adminAlphaToken,
      body: {
        title: 'E2E工作台跨企隔离验证公告',
        content: '仅 Demo Alpha 企业成员可见此工作台置顶系统公告。',
        isPinned: true,
      },
    });
    expect(annCreate.status).toBe(201);
    const annId = annCreate.json.data.id as string;

    const alphaOv = await req('GET', '/api/v1/workbench/overview?role=boss', { token: adminAlphaToken });
    expect(
      (alphaOv.json.data.announcements as Array<{ id: string }>).some((a) => a.id === annId),
    ).toBe(true);

    // Switch to Demo Beta -> Alpha announcement MUST NOT leak under FORCE RLS
    const switchBeta = await req('POST', '/api/v1/auth/switch-company', {
      token: adminAlphaToken,
      body: { companyId: DEMO_IDS.companyBeta },
    });
    expect(switchBeta.status).toBe(200);
    const betaToken = switchBeta.json.data.accessToken as string;

    const betaOv = await req('GET', '/api/v1/workbench/overview?role=boss', { token: betaToken });
    expect(betaOv.status).toBe(200);
    expect(
      (betaOv.json.data.announcements as Array<{ id: string }>).some((a) => a.id === annId),
    ).toBe(false);

    // Switch back to Alpha and clean up announcement
    const switchAlphaBack = await req('POST', '/api/v1/auth/switch-company', {
      token: betaToken,
      body: { companyId: DEMO_IDS.companyAlpha },
    });
    expect(switchAlphaBack.status).toBe(200);
    adminAlphaToken = switchAlphaBack.json.data.accessToken as string;

    const delAnn = await req('DELETE', `/api/v1/workbench/announcements/${annId}`, {
      token: adminAlphaToken,
    });
    expect(delAnn.status).toBe(200);
  });

  it('supports QFT 1:1 RBAC permission center: departments, employees, positions, merge/copy/lookup, core fields, face verify & 5-tab audit logs', async () => {
    const suffix = Date.now().toString().slice(-5);

    // 1. Department tree CRUD
    const deptTreeBefore = await req('GET', '/api/v1/rbac/departments', { token: adminAlphaToken });
    expect(deptTreeBefore.status).toBe(200);
    expect(Array.isArray(deptTreeBefore.json.data.departments)).toBe(true);
    const rootDeptId = deptTreeBefore.json.data.departments[0]?.id as string;
    expect(rootDeptId).toBeTruthy();

    const createDeptRes = await req('POST', '/api/v1/rbac/departments', {
      token: adminAlphaToken,
      body: {
        parentId: rootDeptId,
        deptName: `E2E临时业务部_${suffix}`,
        sortOrder: 99,
      },
    });
    expect(createDeptRes.status).toBe(201);
    const newDeptId = createDeptRes.json.data.id as string;

    const patchDeptRes = await req('PATCH', `/api/v1/rbac/departments/${newDeptId}`, {
      token: adminAlphaToken,
      body: { deptName: `E2E更新部门_${suffix}`, sortOrder: 88 },
    });
    expect(patchDeptRes.status).toBe(200);
    expect(patchDeptRes.json.data.deptName).toBe(`E2E更新部门_${suffix}`);

    // 2. Position templates, create, copy, merge candidates, merge, lookup & SUPER_ADMIN protection
    const tplRes = await req('GET', '/api/v1/rbac/position-templates', { token: adminAlphaToken });
    expect(tplRes.status).toBe(200);
    expect(tplRes.json.data.length).toBeGreaterThanOrEqual(3);

    const posListRes = await req('GET', '/api/v1/rbac/positions', { token: adminAlphaToken });
    expect(posListRes.status).toBe(200);
    const superPos = (posListRes.json.data as Array<{ id: string; isSuperManager: boolean }>).find((p) => p.isSuperManager);
    expect(superPos).toBeTruthy();

    // Built-in SUPER_ADMIN deletion must be forbidden
    const delSuperRes = await req('DELETE', `/api/v1/rbac/positions/${superPos!.id}`, { token: adminAlphaToken });
    expect(delSuperRes.status).toBe(403);

    const basePosRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminAlphaToken,
      body: {
        roleCode: `E2E_POS_${suffix}`,
        roleName: `E2E审计专员_${suffix}`,
        description: 'E2E临时创建职位',
        dataRange: 'STORE',
        viewHousingDataMode: 1,
        authCodes: ['finance:bill:view', 'finance'],
        fieldMaskingConfig: {},
        visibleRangePolicy: {
          viewRefineDataMode: 1,
          primaryScopeMode: 'ALL',
          canSeeCityIds: [],
          canSeeStoreIds: [],
          canSeeStoreGroupIds: [],
          canSeeOtherDepositStatus: false,
          canSeeOtherTreatCheckOut: false,
          canSeeOtherTreatBarter: false,
          canSeeOtherTreatSublease: false,
          canSeeRoomIsFreeze: false,
          otherStoreCityIds: [],
          otherStoreIds: [],
          otherStoreGroupIds: [],
          otherStoreNotRented: false,
          otherStoreOneselfDepositStatus: false,
          otherStoreOneselfAlreadyRented: false,
          otherStoreOneselfAlreadyRecv: false,
          otherStoreOtherTreatCheckOut: false,
          otherStoreOtherTreatBarter: false,
          otherStoreOtherTreatSublease: false,
          otherStoreRoomIsFreeze: false,
        },
      },
    });
    expect(basePosRes.status).toBe(201);
    const basePosId = basePosRes.json.data.id as string;

    const copyPosRes = await req('POST', `/api/v1/rbac/positions/${basePosId}/copy`, {
      token: adminAlphaToken,
      body: {
        roleName: `E2E复制审计专员_${suffix}`,
        roleCode: `E2E_POS_COPY_${suffix}`,
      },
    });
    expect(copyPosRes.status).toBe(201);
    const copyPosId = copyPosRes.json.data.id as string;

    const mergeCandidatesRes = await req('GET', '/api/v1/rbac/positions/merge-candidates', { token: adminAlphaToken });
    expect(mergeCandidatesRes.status).toBe(200);
    const candidateIds = (mergeCandidatesRes.json.data as Array<{ positions: Array<{ id: string }> }>).flatMap((g) =>
      g.positions.map((p) => p.id),
    );
    expect(candidateIds).toContain(basePosId);
    expect(candidateIds).toContain(copyPosId);

    const mergeRes = await req('POST', '/api/v1/rbac/positions/merge', {
      token: adminAlphaToken,
      body: {
        sourcePositionIds: [copyPosId],
        targetPositionId: basePosId,
      },
    });
    expect(mergeRes.status).toBe(200);

    // 3. Employee CRUD, toggle status, password reset, Excel export, QR invite -> unassigned -> batch-assign -> delete
    const createEmpRes = await req('POST', '/api/v1/rbac/employees', {
      token: adminAlphaToken,
      body: {
        realName: `E2E授权员工_${suffix}`,
        phone: `139${suffix}001`,
        departmentId: newDeptId,
        positionId: basePosId,
        storeId: DEMO_IDS.storePudong,
        appLoginEnabled: true,
        autoLockDays: 7,
      },
    });
    expect(createEmpRes.status).toBe(201);
    const empId = createEmpRes.json.data.id as string;

    const empListRes = await req('GET', `/api/v1/rbac/employees?keyword=${encodeURIComponent(suffix)}`, {
      token: adminAlphaToken,
    });
    expect(empListRes.status).toBe(200);
    expect((empListRes.json.data.items as Array<{ id: string }>).some((e) => e.id === empId)).toBe(true);

    const empDetailRes = await req('GET', `/api/v1/rbac/employees/${empId}`, { token: adminAlphaToken });
    expect(empDetailRes.status).toBe(200);
    expect(empDetailRes.json.data.displayName).toBe(`E2E授权员工_${suffix}`);

    const prisma = app.get(TenantPrismaService);
    const readEmployee = () => prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.companyMember.findUniqueOrThrow({
        where: { id: empId },
        select: { displayName: true, user: { select: { phoneEncrypted: true, phoneHash: true, phoneMasked: true } } },
      }),
    );
    const before = await readEmployee();
    const mask: string = empDetailRes.json.data.phoneMasked;
    expect(decryptPii(before.user.phoneEncrypted)).toBe(`139${suffix}001`);
    expect(before.user.phoneHash).toBe(hmacBlindIndex(`139${suffix}001`));
    expect(await prisma.runtime.userAccount.findUnique({ where: { phoneHash: hmacBlindIndex(mask) } })).toBeNull();
    for (const phone of [...invalidPhoneWritebacks(mask), ...unsupportedPhoneUpdates(`139${suffix}001`)]) {
      const rejected = await req('PATCH', `/api/v1/rbac/employees/${empId}`, {
        token: adminAlphaToken,
        body: { phone, realName: '测试-勿用 拒绝改名' },
      });
      expect(rejected.status).toBe(400);
      expect(await readEmployee()).toEqual(before);
    }

    const lookupRes = await req('GET', '/api/v1/rbac/permission-lookup?authCode=finance:bill:view', {
      token: adminAlphaToken,
    });
    expect(lookupRes.status).toBe(200);
    expect((lookupRes.json.data.positions as Array<{ id: string }>).some((p) => p.id === basePosId)).toBe(true);

    const updateEmpRes = await req('PATCH', `/api/v1/rbac/employees/${empId}`, {
      token: adminAlphaToken,
      body: { infoCardNo: `CARD-${suffix}`, autoLockDays: 15 },
    });
    expect(updateEmpRes.status).toBe(200);

    const disableEmpRes = await req('PATCH', `/api/v1/rbac/employees/${empId}/status`, {
      token: adminAlphaToken,
      body: { isDisabled: true },
    });
    expect(disableEmpRes.status).toBe(200);
    expect(disableEmpRes.json.data.isDisabled).toBe(true);

    const resetPwdRes = await req('POST', `/api/v1/rbac/employees/${empId}/reset-password`, {
      token: adminAlphaToken,
      body: { newPassword: 'NewPass123!' },
    });
    expect(resetPwdRes.status).toBe(200);

    const exportEmpXlsx = await reqBinary('/api/v1/rbac/employees/export?status=ALL', adminAlphaToken);
    expect(exportEmpXlsx.status).toBe(200);
    expect(exportEmpXlsx.buffer.length).toBeGreaterThan(500);

    // Invite register -> unassigned -> batch-assign -> cleanup
    const inviteRes = await req('POST', '/api/v1/rbac/invite-register', {
      token: adminAlphaToken,
      body: {
        realName: `E2E扫码待分配_${suffix}`,
        phone: `138${suffix}999`,
        storeId: DEMO_IDS.storePudong,
        positionId: basePosId,
      },
    });
    expect(inviteRes.status).toBe(201);
    const inviteEmpId = inviteRes.json.data.id as string;

    const batchAssignRes = await req('POST', '/api/v1/rbac/employees/batch-assign', {
      token: adminAlphaToken,
      body: {
        memberIds: [inviteEmpId],
        departmentId: rootDeptId,
        positionId: basePosId,
        storeId: DEMO_IDS.storePudong,
      },
    });
    expect(batchAssignRes.status).toBe(200);

    // Clean up temporary employees, position, and department
    expect((await req('DELETE', `/api/v1/rbac/employees/${inviteEmpId}`, { token: adminAlphaToken })).status).toBe(200);
    expect((await req('DELETE', `/api/v1/rbac/employees/${empId}`, { token: adminAlphaToken })).status).toBe(200);
    expect((await req('DELETE', `/api/v1/rbac/positions/${basePosId}`, { token: adminAlphaToken })).status).toBe(200);
    expect((await req('DELETE', `/api/v1/rbac/departments/${newDeptId}`, { token: adminAlphaToken })).status).toBe(200);

    // 4. Core fields, face verify & 5-tab audit logs
    const coreBefore = await req('GET', '/api/v1/rbac/core-fields', { token: adminAlphaToken });
    expect(coreBefore.status).toBe(200);
    const coreSave = await req('PUT', '/api/v1/rbac/core-fields', {
      token: adminAlphaToken,
      body: coreBefore.json.data,
    });
    expect(coreSave.status).toBe(200);

    const faceSave = await req('PUT', '/api/v1/rbac/face-verify', {
      token: adminAlphaToken,
      body: { enabled: true, mode: 'TEMP_1H' },
    });
    expect(faceSave.status).toBe(200);
    expect(faceSave.json.data.enabled).toBe(true);
    await req('PUT', '/api/v1/rbac/face-verify', {
      token: adminAlphaToken,
      body: { enabled: false, mode: 'PERMANENT' },
    });

    for (const logTab of ['DEPARTMENT', 'EMPLOYEE', 'POSITION', 'CORE_FIELDS', 'PERMISSION_HISTORY']) {
      const logRes = await req('GET', `/api/v1/rbac/audit-logs?tab=${logTab}`, { token: adminAlphaToken });
      expect(logRes.status).toBe(200);
      expect(Array.isArray(logRes.json.data.items)).toBe(true);
    }
  });

  it('supports Wave 1 QFT parity modules: 申请管理, 工作职责, 出门管理, 库房管理(含调拨与库存守恒), 微信公告, 房东加盟转储备, 评价管理与差评回访', async () => {
    const suffix = Date.now().toString().slice(-5);

    // 1. 审批中心 · 申请管理 (请假扣款定性 + 审批流)
    const appCreate = await req('POST', '/api/v1/approvals/applications', {
      token: adminAlphaToken,
      body: {
        category: 'ATTENDANCE',
        subType: 'LEAVE',
        title: `E2E事假申请_${suffix}`,
        reason: 'E2E事假扣款与审批流程联调',
        leaveCategory: 'PERSONAL',
        durationHours: 8,
        deductAmount: '300.00',
      },
    });
    expect(appCreate.status).toBe(201);
    const appId = appCreate.json.data.id as string;

    const appDecide = await req('POST', `/api/v1/approvals/applications/${appId}/decide`, {
      token: adminAlphaToken,
      body: { decision: 'APPROVE', comment: '同意请假', deductAmount: '280.00' },
    });
    expect(appDecide.status).toBe(200);
    expect(appDecide.json.data.status).toBe('APPROVED');
    expect(appDecide.json.data.deductAmount).toBe('280.00');
    expect((await req('DELETE', `/api/v1/approvals/applications/${appId}`, { token: adminAlphaToken })).status).toBe(200);

    // 2. 人事行政 · 工作职责 (CRUD + 奖惩执行)
    const dutyCreate = await req('POST', '/api/v1/hr/duties', {
      token: adminAlphaToken,
      body: {
        positionName: '门店业务管家',
        dutyCategory: '租后管家',
        dutyTitle: `E2E带看响应_${suffix}`,
        assessmentStandard: '15分钟内响应带看预约',
        frequency: 'PER_EVENT',
        rewardAmount: '25.00',
        penaltyAmount: '50.00',
      },
    });
    expect(dutyCreate.status).toBe(201);
    const dutyId = dutyCreate.json.data.id as string;

    const dutyExec = await req('POST', `/api/v1/hr/duties/${dutyId}/execute`, {
      token: adminAlphaToken,
      body: { type: 'REWARD', memberName: '浦东示例管家', amount: '25.00', remark: '及时响应' },
    });
    expect(dutyExec.status).toBe(200);
    expect(dutyExec.json.data.rewardCount).toBe(1);
    expect((await req('DELETE', `/api/v1/hr/duties/${dutyId}`, { token: adminAlphaToken })).status).toBe(200);

    // 3. 人事行政 · 出门管理 (登记 + 返程自动耗时 + Excel 导出)
    const outCreate = await req('POST', '/api/v1/hr/outings', {
      token: adminAlphaToken,
      body: {
        outingType: '带看房源',
        destination: `E2E广兰路小区_${suffix}`,
        purpose: '实地带看两居室',
        departAt: new Date(Date.now() - 45 * 60_000).toISOString(),
      },
    });
    expect(outCreate.status).toBe(201);
    const outId = outCreate.json.data.id as string;

    const outReturn = await req('POST', `/api/v1/hr/outings/${outId}/return`, {
      token: adminAlphaToken,
      body: { returnRemark: '租客有意向签约' },
    });
    expect(outReturn.status).toBe(200);
    expect(outReturn.json.data.status).toBe('RETURNED');
    expect(outReturn.json.data.durationMinutes).toBeGreaterThanOrEqual(40);

    const outXlsx = await reqBinary('/api/v1/hr/outings/export', adminAlphaToken);
    expect(outXlsx.status).toBe(200);
    expect(outXlsx.buffer.length).toBeGreaterThan(500);
    expect((await req('DELETE', `/api/v1/hr/outings/${outId}`, { token: adminAlphaToken })).status).toBe(200);

    // 4. 人事行政 · 库房管理 (建库 + 建项 + 入库 + 出库 + 越界拦截 + 调拨 + Excel)
    const wh1Res = await req('POST', '/api/v1/hr/warehouses', {
      token: adminAlphaToken,
      body: { warehouseName: `E2E源库房_${suffix}`, managerName: '管理员' },
    });
    const wh2Res = await req('POST', '/api/v1/hr/warehouses', {
      token: adminAlphaToken,
      body: { warehouseName: `E2E目标库房_${suffix}`, managerName: '店长' },
    });
    expect(wh1Res.status).toBe(201);
    expect(wh2Res.status).toBe(201);
    const wh1Id = wh1Res.json.data.id as string;
    const wh2Id = wh2Res.json.data.id as string;

    const itemRes = await req('POST', '/api/v1/hr/warehouse-items', {
      token: adminAlphaToken,
      body: {
        warehouseId: wh1Id,
        itemName: `E2E测试门锁_${suffix}`,
        goodsType: '智能硬件',
        goodsSource: '集中采购',
        unit: '把',
        unitPrice: '300.00',
        currentQty: 10,
        minAlertQty: 2,
      },
    });
    expect(itemRes.status).toBe(201);
    const itemId = itemRes.json.data.id as string;

    // 出库 4 -> 余 6
    const txOut = await req('POST', '/api/v1/hr/warehouse-txs', {
      token: adminAlphaToken,
      body: { itemId, txType: 'OUT', quantity: 4, handlerName: '管家', remark: '装门测试' },
    });
    expect(txOut.status).toBe(201);
    expect(txOut.json.data.afterQty).toBe(6);

    // 越界出库 10 -> 必须被拦截 400
    const txOver = await req('POST', '/api/v1/hr/warehouse-txs', {
      token: adminAlphaToken,
      body: { itemId, txType: 'OUT', quantity: 10, handlerName: '管家' },
    });
    expect(txOver.status).toBe(400);

    // 调拨 2 到 wh2 -> wh1 余 4，wh2 新增对应物资且余 2
    const txTransfer = await req('POST', '/api/v1/hr/warehouse-txs', {
      token: adminAlphaToken,
      body: { itemId, txType: 'TRANSFER', quantity: 2, targetWarehouseId: wh2Id, handlerName: '管理员' },
    });
    expect(txTransfer.status).toBe(201);
    expect(txTransfer.json.data.afterQty).toBe(4);

    const wh2ItemsRes = await req('GET', `/api/v1/hr/warehouse-items?warehouseId=${wh2Id}`, { token: adminAlphaToken });
    expect(wh2ItemsRes.status).toBe(200);
    const wh2Item = (wh2ItemsRes.json.data.items as Array<{ id: string; itemName: string; currentQty: number }>).find(
      (it) => it.itemName === `E2E测试门锁_${suffix}`,
    );
    expect(wh2Item).toBeDefined();
    expect(wh2Item?.currentQty).toBe(2);

    // 清零 wh1 余 4 与 wh2 余 2 -> 删除两库房物资与两库房
    await req('POST', '/api/v1/hr/warehouse-txs', {
      token: adminAlphaToken,
      body: { itemId, txType: 'DAMAGED', quantity: 4, handlerName: '管理员', remark: 'E2E清理核销' },
    });
    if (wh2Item) {
      await req('POST', '/api/v1/hr/warehouse-txs', {
        token: adminAlphaToken,
        body: { itemId: wh2Item.id, txType: 'DAMAGED', quantity: 2, handlerName: '管理员', remark: 'E2E清理目标库房核销' },
      });
    }
    const whXlsx = await reqBinary('/api/v1/hr/warehouse-items/export', adminAlphaToken);
    expect(whXlsx.status).toBe(200);
    expect(whXlsx.buffer.length).toBeGreaterThan(500);

    expect((await req('DELETE', `/api/v1/hr/warehouse-items/${itemId}`, { token: adminAlphaToken })).status).toBe(200);
    expect((await req('DELETE', `/api/v1/hr/warehouses/${wh1Id}`, { token: adminAlphaToken })).status).toBe(200);
    if (wh2Item) {
      expect((await req('DELETE', `/api/v1/hr/warehouse-items/${wh2Item.id}`, { token: adminAlphaToken })).status).toBe(200);
    }
    expect((await req('DELETE', `/api/v1/hr/warehouses/${wh2Id}`, { token: adminAlphaToken })).status).toBe(200);

    // 5. 微信管理 · 微信公告 / 房东加盟(一键转储备房源) / 评价管理(差评回访闭环)
    const wxAnn = await req('POST', '/api/v1/wechat/announcements', {
      token: adminAlphaToken,
      body: {
        title: `E2E微信公告_${suffix}`,
        category: '系统通知',
        audience: 'TENANT',
        content: '春节安全注意事项',
        isPinned: true,
        status: 'PUBLISHED',
      },
    });
    expect(wxAnn.status).toBe(201);
    expect((await req('DELETE', `/api/v1/wechat/announcements/${wxAnn.json.data.id}`, { token: adminAlphaToken })).status).toBe(200);

    const joinRes = await req('POST', '/api/v1/wechat/landlord-joins', {
      token: adminAlphaToken,
      body: {
        landlordName: `E2E张业主_${suffix}`,
        phone: '13988886666',
        communityName: `E2E云锦小区_${suffix}`,
        joinMethod: '全权委托托管',
        expectedRent: '6200.00',
      },
    });
    expect(joinRes.status).toBe(201);
    const joinId = joinRes.json.data.id as string;

    const followRes = await req('POST', `/api/v1/wechat/landlord-joins/${joinId}/follow`, {
      token: adminAlphaToken,
      body: { status: 'FOLLOWING', progressResult: '已约上门勘房', note: '本周六上午勘房' },
    });
    expect(followRes.status).toBe(200);

    const convRes = await req('POST', `/api/v1/wechat/landlord-joins/${joinId}/convert-reserve`, {
      token: adminAlphaToken,
    });
    expect(convRes.status).toBe(200);
    expect(convRes.json.data.reserveHousingId).toBeTruthy();

    // 清理转入的储备房源和加盟线索
    await req('DELETE', `/api/v1/reserve-housings/${convRes.json.data.reserveHousingId}`, { token: adminAlphaToken });
    expect((await req('DELETE', `/api/v1/wechat/landlord-joins/${joinId}`, { token: adminAlphaToken })).status).toBe(200);

    const revCreate = await req('POST', '/api/v1/wechat/reviews', {
      token: adminAlphaToken,
      body: {
        roomAddress: `E2E张江小区 302室_${suffix}`,
        tenantName: 'E2E评价租客',
        sceneType: 'REPAIR',
        overallScore: 2,
        comment: '维修响应偏慢',
      },
    });
    expect(revCreate.status).toBe(201);
    expect(revCreate.json.data.isLowScore).toBe(true);
    expect(revCreate.json.data.followStatus).toBe('PENDING_VISIT');

    const revVisit = await req('POST', `/api/v1/wechat/reviews/${revCreate.json.data.id}/follow-up`, {
      token: adminAlphaToken,
      body: { followNote: '已电话致歉并免除本次辅材费用，客户认可' },
    });
    expect(revVisit.status).toBe(200);
    expect(revVisit.json.data.followStatus).toBe('VISITED');
    expect((await req('DELETE', `/api/v1/wechat/reviews/${revCreate.json.data.id}`, { token: adminAlphaToken })).status).toBe(200);
  });

  it('supports Wave 2 QFT parity modules: 营销推广 6 项(代金券/推广渠道/出房通/58租客/资金监管) 与 商务中心(商城/充值缴费联动配额账本/应用市场)', async () => {
    const suffix = Date.now().toString().slice(-5);

    // 1. 代金券：建活动 -> 发放 -> 核销 -> 导出 Excel -> 清理
    const campRes = await req('POST', '/api/v1/marketing/coupons/campaigns', {
      token: adminAlphaToken,
      body: {
        campaignName: `E2E代金券活动_${suffix}`,
        couponType: 'CASH',
        faceValue: '200.00',
        minSpendAmount: '1500.00',
        totalQuota: 5,
        applicableScope: 'ALL',
        validFrom: '2026-11-01',
        validTo: '2027-06-30',
        status: 'ACTIVE',
      },
    });
    expect(campRes.status).toBe(201);
    const campId = campRes.json.data.id as string;

    const issueRes = await req('POST', '/api/v1/marketing/coupons/issues', {
      token: adminAlphaToken,
      body: {
        campaignId: campId,
        recipientName: 'E2E领券租客',
        recipientPhone: '13811112222',
        roomAddress: `E2E碧波苑 101_${suffix}`,
      },
    });
    expect(issueRes.status).toBe(201);
    const issueId = issueRes.json.data.id as string;

    const useRes = await req('POST', `/api/v1/marketing/coupons/issues/${issueId}/use`, {
      token: adminAlphaToken,
      body: { usedBillCode: `ZD-E2E-${suffix}`, remark: 'E2E首月租金核销' },
    });
    expect(useRes.status).toBe(200);
    expect(useRes.json.data.issueStatus).toBe('USED');

    const couponXlsx = await reqBinary('/api/v1/marketing/coupons/issues/export', adminAlphaToken);
    expect(couponXlsx.status).toBe(200);
    expect(couponXlsx.buffer.length).toBeGreaterThan(500);

    // 有核销记录的活动受保护不可直删 (409)
    expect((await req('DELETE', `/api/v1/marketing/coupons/campaigns/${campId}`, { token: adminAlphaToken })).status).toBe(409);

    // 2. 房源推广 & 出房通：渠道授权 + 同步 + 发房 + 审核 + 下架 + 删除
    const chUpsert = await req('PUT', '/api/v1/marketing/promotion/channels/XIANYU', {
      token: adminAlphaToken,
      body: { accountName: `E2E闲鱼沙箱_${suffix}`, authStatus: 'SANDBOX', autoSyncPrice: true, autoOffShelfWhenRented: true },
    });
    expect(chUpsert.status).toBe(200);

    const chSync = await req('POST', '/api/v1/marketing/promotion/channels/CHUFANGTONG/sync', { token: adminAlphaToken });
    expect(chSync.status).toBe(200);
    expect(chSync.json.data.receipt).toMatch(/^SYNC-CHUF/);

    const listCreate = await req('POST', '/api/v1/marketing/promotion/listings', {
      token: adminAlphaToken,
      body: {
        channelCode: 'XIANYU',
        title: `E2E闲鱼测试推房_${suffix}`,
        roomAddress: '张江碧波苑 101室',
        businessType: 'JOINT',
        listedPrice: '2850.00',
        publishStatus: 'PENDING_AUDIT',
      },
    });
    expect(listCreate.status).toBe(201);
    const listingId = listCreate.json.data.id as string;

    const listAudit = await req('POST', `/api/v1/marketing/promotion/listings/${listingId}/audit`, {
      token: adminAlphaToken,
      body: { decision: 'APPROVE', auditRemark: '通过审核' },
    });
    expect(listAudit.status).toBe(200);
    expect(listAudit.json.data.publishStatus).toBe('PUBLISHED');

    const listOff = await req('POST', `/api/v1/marketing/promotion/listings/${listingId}/offline`, { token: adminAlphaToken });
    expect(listOff.status).toBe(200);
    expect(listOff.json.data.publishStatus).toBe('OFFLINE');
    expect((await req('DELETE', `/api/v1/marketing/promotion/listings/${listingId}`, { token: adminAlphaToken })).status).toBe(200);

    // 3. 58 租客直签订单
    const t58Create = await req('POST', '/api/v1/marketing/tenant58/orders', {
      token: adminAlphaToken,
      body: {
        roomAddress: '张江碧波苑 101室 · B室',
        tenantName: `E2E58租客_${suffix}`,
        tenantPhone: '13966665555',
        monthlyRent: '2800.00',
        leaseMonths: 12,
      },
    });
    expect(t58Create.status).toBe(201);
    const t58Id = t58Create.json.data.id as string;

    const t58Sign = await req('PATCH', `/api/v1/marketing/tenant58/orders/${t58Id}`, {
      token: adminAlphaToken,
      body: { orderStatus: 'SIGNED', contractNo: `ZK-E2E-${suffix}`, followNote: 'E2E签约完成' },
    });
    expect(t58Sign.status).toBe(200);
    expect(t58Sign.json.data.orderStatus).toBe('SIGNED');

    const t58Xlsx = await reqBinary('/api/v1/marketing/tenant58/orders/export', adminAlphaToken);
    expect(t58Xlsx.status).toBe(200);
    expect(t58Xlsx.buffer.length).toBeGreaterThan(500);
    expect((await req('DELETE', `/api/v1/marketing/tenant58/orders/${t58Id}`, { token: adminAlphaToken })).status).toBe(200);

    // 4. 资金监管：建账 -> 上报 -> 解冻(含超额拦截) -> Excel -> 清理
    const supCreate = await req('POST', '/api/v1/marketing/supervisions', {
      token: adminAlphaToken,
      body: {
        cityName: '上海市',
        regulatorName: '上海市住房租赁监管平台(沙箱)',
        bankName: '建设银行张江支行',
        escrowAccountMasked: '6227 **** **** 1234',
        roomAddress: `E2E监管房源_${suffix}`,
        tenantName: 'E2E监管租客',
        supervisedAmount: '3000.00',
      },
    });
    expect(supCreate.status).toBe(201);
    const supId = supCreate.json.data.id as string;

    const supReport = await req('POST', `/api/v1/marketing/supervisions/${supId}/report`, {
      token: adminAlphaToken,
      body: { remark: 'E2E监管报送' },
    });
    expect(supReport.status).toBe(200);
    expect(supReport.json.data.reportStatus).toBe('SUPERVISING');
    expect(supReport.json.data.lastReceiptNo).toMatch(/^SUP-RCPT-/);

    // 超额解冻拦截
    const supOver = await req('POST', `/api/v1/marketing/supervisions/${supId}/release`, {
      token: adminAlphaToken,
      body: { releaseAmount: '3500.00' },
    });
    expect(supOver.status).toBe(400);

    // 全额解冻完结
    const supRelease = await req('POST', `/api/v1/marketing/supervisions/${supId}/release`, {
      token: adminAlphaToken,
      body: { releaseAmount: '3000.00', remark: '合同结束全额解冻' },
    });
    expect(supRelease.status).toBe(200);
    expect(supRelease.json.data.reportStatus).toBe('RELEASED');

    const supXlsx = await reqBinary('/api/v1/marketing/supervisions/export', adminAlphaToken);
    expect(supXlsx.status).toBe(200);
    expect(supXlsx.buffer.length).toBeGreaterThan(500);
    expect((await req('DELETE', `/api/v1/marketing/supervisions/${supId}`, { token: adminAlphaToken })).status).toBe(200);

    // 5. 商务中心：读取 SMS_COUNT 初始配额 -> 下单充值包 -> 支付 -> 校验配额账本真实增加 & 流水落库 -> 开票 -> 应用开关
    const bizBefore = await req('GET', '/api/v1/business/overview', { token: adminAlphaToken });
    expect(bizBefore.status).toBe(200);
    const smsBefore = (bizBefore.json.data.quotas as Array<{ quotaType: string; totalPurchased: number }>).find(
      (q) => q.quotaType === 'SMS_COUNT',
    );
    expect(smsBefore).toBeDefined();
    const smsBeforeTotal = smsBefore!.totalPurchased;

    const bizOrderRes = await req('POST', '/api/v1/business/orders', {
      token: adminAlphaToken,
      body: {
        orderCategory: 'RECHARGE',
        skuCode: 'SMS_PACK_1000',
        quantity: 1,
        payChannel: 'ALIPAY',
        payImmediately: false,
        remark: `E2E短信包充值_${suffix}`,
      },
    });
    expect(bizOrderRes.status).toBe(201);
    const bizOrderId = bizOrderRes.json.data.id as string;

    const bizPayRes = await req('POST', `/api/v1/business/orders/${bizOrderId}/pay`, {
      token: adminAlphaToken,
      body: { payChannel: 'ALIPAY' },
    });
    expect(bizPayRes.status).toBe(200);
    expect(bizPayRes.json.data.payStatus).toBe('PAID');
    expect(bizPayRes.json.data.ledgerAfter?.totalPurchased).toBe(smsBeforeTotal + 1000);

    const bizAfter = await req('GET', '/api/v1/business/overview', { token: adminAlphaToken });
    expect(bizAfter.status).toBe(200);
    const smsAfter = (bizAfter.json.data.quotas as Array<{ quotaType: string; totalPurchased: number }>).find(
      (q) => q.quotaType === 'SMS_COUNT',
    );
    expect(smsAfter?.totalPurchased).toBe(smsBeforeTotal + 1000);
    expect(
      (bizAfter.json.data.recentTransactions as Array<{ bizRefType: string; bizRefId: string; delta: number }>).some(
        (t) => t.bizRefType === 'BUSINESS_ORDER' && t.bizRefId === bizOrderId && t.delta === 1000,
      ),
    ).toBe(true);

    const invRes = await req('POST', `/api/v1/business/orders/${bizOrderId}/invoice`, { token: adminAlphaToken });
    expect(invRes.status).toBe(200);
    expect(invRes.json.data.invoiceStatus).toBe('ISSUED');

    const appToggleRes = await req('POST', '/api/v1/business/apps/APP_TAX_E_INVOICE/toggle', {
      token: adminAlphaToken,
      body: { subStatus: 'TRIAL' },
    });
    expect(appToggleRes.status).toBe(200);
    expect(appToggleRes.json.data.subStatus).toBe('TRIAL');
  });

  it('supports Wave 3 lease extensions: 33-dim filters, classic-bundle, room excel round-trip, patrol->repair, verify->filing, hotel->finance, crm rankings & batch-delete work-orders', async () => {
    const suffix = Date.now().toString().slice(-6);

    // 1. Rooms extended filters + classic split bundle + Excel export/import round-trip
    const roomsRes = await req('GET', '/api/v1/rooms?pageSize=20&onlyExpired=false', { token: adminAlphaToken });
    expect(roomsRes.status).toBe(200);
    const firstRoom = (roomsRes.json.data as Array<{ id: string; housingId: string; pricingAmount: string }>).find(
      (r) => r.id === DEMO_IDS.roomAlphaJointA,
    );
    expect(firstRoom).toBeTruthy();

    const bundleRes = await req('GET', `/api/v1/housings/${firstRoom!.housingId}/classic-bundle`, {
      token: adminAlphaToken,
    });
    expect(bundleRes.status).toBe(200);
    expect(bundleRes.json.data.housing.id).toBe(firstRoom!.housingId);
    expect(Array.isArray(bundleRes.json.data.rooms)).toBe(true);
    expect(Array.isArray(bundleRes.json.data.tenantContracts)).toBe(true);
    expect(Array.isArray(bundleRes.json.data.auditLogs)).toBe(true);

    const exportRoomsBin = await reqBinary('/api/v1/rooms/export', adminAlphaToken);
    expect(exportRoomsBin.status).toBe(200);
    const exportWb = XLSX.read(exportRoomsBin.buffer, { type: 'buffer' });
    const firstSheet = exportWb.Sheets[exportWb.SheetNames[0]];
    const exportedRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(firstSheet);
    expect(exportedRows.length).toBeGreaterThan(0);

    // Import 1 new room via Excel workbook
    const importWb = XLSX.utils.book_new();
    const importWs = XLSX.utils.json_to_sheet([
      {
        '房源编号': `IMP-E2E-${suffix}`,
        '门店': '浦东张江示范店',
        '小区项目': '张江汤臣豪园',
        '门牌号': `E2E-${suffix}室`,
        '房间号': '整套',
        '业态': '整租',
        '定价(元)': '4200.00',
        '收房底价(元)': '3500.00',
        '朝向': '南',
        '楼层': '8',
        '套内面积(㎡)': '55.00',
        '房型': '1室1厅',
      },
    ]);
    XLSX.utils.book_append_sheet(importWb, importWs, '房源导入');
    const importBuf = XLSX.write(importWb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const importRes = await req('POST', '/api/v1/rooms/import', {
      token: adminAlphaToken,
      body: { dataBase64: importBuf.toString('base64') },
    });
    expect(importRes.status).toBe(201);
    expect(importRes.json.data.importedCount).toBe(1);

    // 2. Patrol rule -> generate tasks -> complete with ISSUE_FOUND -> convert to RepairWorkOrder -> export
    const patrolRuleRes = await req('POST', '/api/v1/patrol/rules', {
      token: adminAlphaToken,
      body: {
        ruleName: `E2E月度巡房_${suffix}`,
        businessType: 'JOINT',
        storeId: DEMO_IDS.storePudong,
        cycleType: 'MONTHLY',
        checklistItems: [{ itemName: '水电燃气阀闭锁检查', required: true }],
        assigneeName: '示范巡检员',
        isActive: true,
      },
    });
    expect(patrolRuleRes.status).toBe(201);
    const ruleId = patrolRuleRes.json.data.id as string;

    const genRes = await req('POST', `/api/v1/patrol/rules/${ruleId}/generate`, {
      token: adminAlphaToken,
      body: { scheduledDate: '2026-06-15', limit: 1 },
    });
    expect(genRes.status).toBe(200);
    expect(genRes.json.data.createdCount).toBe(1);
    const patrolTaskId = genRes.json.data.taskIds[0] as string;

    const completePatrolRes = await req('POST', `/api/v1/patrol/tasks/${patrolTaskId}/complete`, {
      token: adminAlphaToken,
      body: {
        status: 'ISSUE_FOUND',
        score: 75,
        checkResults: [{ itemName: '水电燃气阀闭锁检查', passed: false, note: '卫生间地漏轻微堵塞' }],
        issueSummary: '卫生间地漏轻微堵塞',
      },
    });
    expect(completePatrolRes.status).toBe(200);
    expect(completePatrolRes.json.data.status).toBe('ISSUE_FOUND');

    const convertRes = await req('POST', `/api/v1/patrol/tasks/${patrolTaskId}/convert-repair`, {
      token: adminAlphaToken,
      body: {},
    });
    expect(convertRes.status).toBe(200);
    const convertedWorkOrderId = convertRes.json.data.workOrderId as string;
    expect(convertedWorkOrderId).toBeTruthy();

    // 3. Property Verify batch + filing + export
    const batchVerifyRes = await req('POST', '/api/v1/property-verify/batch', {
      token: adminAlphaToken,
      body: {
        roomIds: [DEMO_IDS.roomAlphaJointA],
        cityName: '上海市',
        verifyChannel: '上海市住房租赁公共服务平台(沙箱)',
        certNoPrefix: `沪2026-${suffix}`,
      },
    });
    expect(batchVerifyRes.status).toBe(200);
    expect(batchVerifyRes.json.data.verifiedCount).toBe(1);
    const verifyId = batchVerifyRes.json.data.ids[0] as string;

    const filingRes = await req('POST', `/api/v1/property-verify/${verifyId}/filing`, {
      token: adminAlphaToken,
      body: { filingNo: `WQ-E2E-${suffix}` },
    });
    expect(filingRes.status).toBe(200);
    expect(filingRes.json.data.verifyStatus).toBe('FILED');
    expect(filingRes.json.data.filingNo).toBe(`WQ-E2E-${suffix}`);

    // 4. Hotel short order create -> CHECK_IN (password) -> CHECK_OUT (postToFinance -> FinanceBill)
    const createHotelRes = await req('POST', '/api/v1/hotel-orders', {
      token: adminAlphaToken,
      body: {
        roomId: DEMO_IDS.roomAlphaJointB,
        roomAddress: '张江汤臣豪园 1栋102室 B卧',
        storeId: DEMO_IDS.storePudong,
        channelSource: 'MEITUAN',
        guestName: `王短租_${suffix}`,
        guestPhone: '13800138999',
        checkInDate: '2026-06-20',
        checkOutDate: '2026-06-22',
        nightlyRate: '220.00',
        depositAmount: '200.00',
        paidAmount: '220.00',
      },
    });
    expect(createHotelRes.status).toBe(201);
    const hotelOrderId = createHotelRes.json.data.id as string;
    expect(createHotelRes.json.data.nights).toBe(2);
    expect(createHotelRes.json.data.totalAmount).toBe('440.00');

    const checkInRes = await req('POST', `/api/v1/hotel-orders/${hotelOrderId}/transition`, {
      token: adminAlphaToken,
      body: { action: 'CHECK_IN', postToFinance: false },
    });
    expect(checkInRes.status).toBe(200);
    expect(checkInRes.json.data.orderStatus).toBe('CHECKED_IN');
    expect(checkInRes.json.data.doorPasswordCode).toBeTruthy();

    const checkOutRes = await req('POST', `/api/v1/hotel-orders/${hotelOrderId}/transition`, {
      token: adminAlphaToken,
      body: { action: 'CHECK_OUT', postToFinance: true },
    });
    expect(checkOutRes.status).toBe(200);
    expect(checkOutRes.json.data.orderStatus).toBe('CHECKED_OUT');
    expect(checkOutRes.json.data.financeBillId).toBeTruthy();

    // 5. CRM Rankings & Protect Rules
    const rankingsRes = await req('GET', '/api/v1/crm/rankings', { token: adminAlphaToken });
    expect(rankingsRes.status).toBe(200);
    expect(Array.isArray(rankingsRes.json.data.rankings)).toBe(true);

    const protectSaveRes = await req('PUT', '/api/v1/crm/protect-rules', {
      token: adminAlphaToken,
      body: {
        privateProtectDays: 20,
        autoReleasePublicDays: 45,
        maxPrivateCustomersPerStaff: 60,
        reserveHousingRequireAudit: true,
        preventDuplicatePhone: true,
      },
    });
    expect(protectSaveRes.status).toBe(200);
    expect(protectSaveRes.json.data.privateProtectDays).toBe(20);

    // 6. Batch delete WorkOrders (delete the patrol-converted workOrder)
    const batchDelRes = await req('POST', '/api/v1/work-orders/batch-delete', {
      token: adminAlphaToken,
      body: { orderIds: [convertedWorkOrderId] },
    });
    expect(batchDelRes.status).toBe(200);
    expect(batchDelRes.json.data.deletedCount).toBe(1);
  });
});

describe('联系资料编辑拒绝 Unicode 控制字符和拆开的姓名掩码', () => {
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  let token: string;

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(TenantPrismaService);
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { account: 'admin@demo.local', password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.statusCode).toBe(200);
    token = login.json().data.tokens.accessToken;
  });

  afterAll(async () => {
    await app?.close();
  });

  function request(method: 'POST' | 'PATCH' | 'PUT', url: string, payload: Record<string, unknown>) {
    return app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
  }

  async function expectRejectedContactUpdate<T>(
    method: 'PATCH' | 'PUT',
    url: string,
    phoneField: string,
    nameField: string,
    readContact: () => Promise<T>,
  ) {
    const before = await readContact();
    for (const payload of [
      { [phoneField]: '1381234\u007f0000', [nameField]: '李明' },
      { [phoneField]: '1381234\u00010000' },
      { [phoneField]: '13812340000\u009f' },
      { [phoneField]: '\t13812340000' },
      { [phoneField]: '138\u206012340000' },
      { [phoneField]: '138\u300012340000' },
      { [phoneField]: '138 12340000' },
      { [nameField]: '李\u007f明' },
      { [nameField]: '李\u0001明' },
      { [nameField]: '李* *' },
    ]) {
      const rejected = await request(method, url, payload);
      expect(rejected.statusCode, `${method} ${url} ${JSON.stringify(payload)}`).toBe(400);
      expect(await readContact()).toStrictEqual(before);
    }
  }

  it('储备房源保留业主姓名及电话密文和掩码', async () => {
    const url = '/api/v1/crm/reserve-housings';
    const created = await request('POST', url, {
      storeId: DEMO_IDS.storePudong,
      businessType: 'WHOLE',
      propertyAddress: `测试-勿用 联系资料 ${randomUUID()}`,
      ownerSurname: '王明',
      ownerPhone: '13812340000',
    });
    expect(created.statusCode, created.body).toBe(201);
    const { id } = created.json().data as { id: string };
    try {
      const readContact = () => prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.reserveHousing.findUniqueOrThrow({
          where: { id }, select: { ownerSurname: true, ownerPhoneEncrypted: true, ownerPhoneMasked: true },
        }),
      );
      await expectRejectedContactUpdate('PATCH', `${url}/${id}`, 'ownerPhone', 'ownerSurname', readContact);
    } finally {
      await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveHousing.delete({ where: { id } }));
    }
  });

  it('供应商和工人的 PATCH / PUT 都保留姓名及电话密文、哈希和掩码', async () => {
    const supplier = await request('POST', '/api/v1/suppliers', {
      supplierName: `测试-勿用 联系资料 ${randomUUID()}`, contactName: '王明', contactPhone: '13812340000',
    });
    expect(supplier.statusCode, supplier.body).toBe(201);
    const { id: supplierId } = supplier.json().data as { id: string };
    const supplierUrl = `/api/v1/suppliers/${supplierId}`;
    try {
      const worker = await request('POST', `${supplierUrl}/workers`, {
        supplierId, workerName: '张明', workerPhone: '13856780000',
      });
      expect(worker.statusCode, worker.body).toBe(201);
      const { id: workerId } = worker.json().data as { id: string };
      const readContacts = () => prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.supplier.findUniqueOrThrow({
          where: { id: supplierId },
          select: {
            contactName: true,
            contactPhoneEncrypted: true,
            contactPhoneHash: true,
            contactPhoneMasked: true,
            workers: {
              where: { id: workerId },
              select: { workerName: true, phoneEncrypted: true, phoneHash: true, phoneMasked: true },
            },
          },
        }),
      );
      for (const method of ['PATCH', 'PUT'] as const) {
        await expectRejectedContactUpdate(method, supplierUrl, 'contactPhone', 'contactName', readContacts);
        await expectRejectedContactUpdate(
          method, `${supplierUrl}/workers/${workerId}`, 'workerPhone', 'workerName', readContacts,
        );
      }
    } finally {
      await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.supplierWorker.deleteMany({ where: { supplierId } });
        await tx.supplier.delete({ where: { id: supplierId } });
      });
    }
  });

  it('员工的成员和账号同时保留姓名及电话密文、哈希和掩码', async () => {
    const url = '/api/v1/rbac/employees';
    const phone = `139${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
    const created = await request('POST', url, {
      realName: '王明', phone, positionId: DEMO_IDS.posAlphaStoreMgr, storeId: DEMO_IDS.storePudong,
    });
    expect(created.statusCode, created.body).toBe(201);
    const { id, userId } = created.json().data as { id: string; userId: string };
    try {
      const readContact = () => prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.companyMember.findUniqueOrThrow({
          where: { id },
          select: {
            displayName: true,
            user: { select: { realName: true, phoneEncrypted: true, phoneHash: true, phoneMasked: true } },
          },
        }),
      );
      await expectRejectedContactUpdate('PATCH', `${url}/${id}`, 'phone', 'realName', readContact);
    } finally {
      await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.companyMember.delete({ where: { id } }));
      await prisma.runtime.userAccount.delete({ where: { id: userId } });
    }
  });
});

describe('员工编辑拒绝姓名和电话掩码写回', () => {
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  let headers: { authorization: string };
  const url = '/api/v1/rbac/employees';

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(TenantPrismaService);
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { account: 'admin@demo.local', password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.statusCode, login.body).toBe(200);
    headers = { authorization: `Bearer ${login.json().data.tokens.accessToken}` };
  });

  afterAll(async () => {
    await app?.close();
  });

  it('拒绝掩码并保留成员姓名、账号姓名和电话三列', async () => {
    const { encryptPii, hashPassword, maskPhone } = await import('@mengine/domain-rules');
    const phone = `139${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
    const realName = '王 小明';
    const user = await prisma.runtime.userAccount.create({
      data: {
        username: `test-employee-${randomUUID()}`,
        phoneEncrypted: encryptPii(phone),
        phoneHash: hmacBlindIndex(phone),
        phoneMasked: maskPhone(phone),
        passwordHash: hashPassword(randomUUID()),
        realName,
        status: 'ACTIVE',
      },
    });
    let memberId: string | undefined;
    try {
      const created = await app.inject({
        method: 'POST', url, headers,
        payload: { realName, phone, positionId: DEMO_IDS.posAlphaStoreMgr, storeId: DEMO_IDS.storePudong },
      });
      expect(created.statusCode, created.body).toBe(201);
      const member = created.json().data as { id: string; userId: string };
      memberId = member.id;
      expect(member.userId).toBe(user.id);
      const readContact = () => prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.companyMember.findUniqueOrThrow({
          where: { id: member.id },
          select: {
            displayName: true,
            user: { select: { realName: true, phoneEncrypted: true, phoneHash: true, phoneMasked: true } },
          },
        }),
      );
      const before = await readContact();
      for (const payload of [
        { realName: '**** **** **** 1234' },
        { realName: '13 ****0000' },
        { realName: '李明', phone: '+86138****0000' },
        { phone: '138***0000' },
        { phone: '1381234*0000' },
      ]) {
        const rejected = await app.inject({ method: 'PATCH', url: `${url}/${member.id}`, headers, payload });
        expect(rejected.statusCode, rejected.body).toBe(400);
        expect(await readContact()).toStrictEqual(before);
      }
    } finally {
      if (memberId) {
        await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
          tx.companyMember.deleteMany({ where: { id: memberId, userId: user.id } }),
        );
      }
      await prisma.runtime.userAccount.delete({ where: { id: user.id } });
    }
  });

  it('新增员工拒绝含星号的电话号码', async () => {
    const rejected = await app.inject({
      method: 'POST', url, headers,
      payload: {
        realName: '测试-勿用 员工号码',
        phone: '+86138****0000',
        positionId: DEMO_IDS.posAlphaStoreMgr,
        storeId: DEMO_IDS.storePudong,
      },
    });
    expect(rejected.statusCode, rejected.body).toBe(400);
    expect(await prisma.runtime.userAccount.findUnique({
      where: { phoneHash: hmacBlindIndex('+86138****0000') },
    })).toBeNull();
  });
});

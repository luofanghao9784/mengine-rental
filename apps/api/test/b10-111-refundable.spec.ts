import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { encryptPii, hashPassword, hmacBlindIndex, maskPhone } from '@mengine/domain-rules';
import { Prisma } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { resolveEarnestRefundableInTx } from '../src/modules/property/earnest-deposit.helper';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const SEED_PASSWORD = process.env.E2E_SEED_PASSWORD;
if (!SEED_PASSWORD) throw new Error('E2E_SEED_PASSWORD must be set for b10-111-refundable.spec.ts');

const TEST_PREFIX = '测试-勿用-B10-111';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ApiResult = { status: number; json: any };

describe('第 9 批 9.6 后续：定金抵扣、退款与登记驳回共同维护可退额（B10-111）', () => {
  let app: NestFastifyApplication;
  let tenantPrisma: TenantPrismaService;
  let adminToken = '';
  let seq = 0;
  const createdHousingIds: string[] = [];
  const createdRoomIds: string[] = [];
  const createdFlowIds: string[] = [];
  const createdPositionIds: string[] = [];
  const createdMemberIds: string[] = [];
  const createdUserIds: string[] = [];
  let originalGatePayload: Prisma.JsonValue;

  const gateWhere = {
    companyId_scopeType_scopeId_ruleDomain_ruleKey: {
      companyId: DEMO_IDS.companyAlpha,
      scopeType: 'COMPANY' as const,
      scopeId: DEMO_IDS.companyAlpha,
      ruleDomain: 'AUDIT_GATE',
      ruleKey: 'contract_gates',
    },
  } satisfies Prisma.BusinessRuleConfigWhereUniqueInput;

  async function req(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH',
    url: string,
    opts?: { token?: string; body?: unknown; headers?: Record<string, string> },
  ): Promise<ApiResult> {
    const res = await app.inject({
      method,
      url,
      headers: {
        ...(opts?.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts?.body ? { 'content-type': 'application/json' } : {}),
        ...opts?.headers,
      },
      payload: opts?.body ? JSON.stringify(opts.body) : undefined,
    });
    return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : {} };
  }

  async function setGates(partial: Record<string, unknown>) {
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.businessRuleConfig.update({
        where: gateWhere,
        data: {
          rulePayload: {
            ...(originalGatePayload as Prisma.JsonObject),
            ...partial,
          } as Prisma.InputJsonValue,
        },
      });
    });
  }

  async function createRoom(label: string): Promise<{ housingId: string; roomId: string; doorNumber: string }> {
    seq += 1;
    const doorNumber = `${TEST_PREFIX}-${label}-${seq}`;
    const created = await req('POST', '/api/v1/housings', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        doorNumber,
        houseCode: `${TEST_PREFIX}-${label}-${seq}`,
        roomCount: 1,
        defaultPricingAmount: '1000.00',
      },
    });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const housingId = created.json.data?.id as string;
    const roomId = created.json.data?.rooms?.[0]?.id as string;
    createdHousingIds.push(housingId);
    createdRoomIds.push(roomId);
    return { housingId, roomId, doorNumber };
  }

  async function registerDeposit(roomId: string, amount: string, prefix = TEST_PREFIX) {
    const res = await req('POST', `/api/v1/rooms/${roomId}/register-deposit`, {
      token: adminToken,
      body: {
        counterpartyName: `${prefix}定金客`,
        counterpartyPhone: '13900021101',
        depositAmount: amount,
        expectedMoveInDate: '2026-12-20',
        remark: `${prefix}定金可退额`,
      },
    });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    return res.json.data as { billId: string | null; approvalId: string | null };
  }

  function contractBody(
    room: { housingId: string; roomId: string },
    input: { rentPrice: string; leaseStart: string; leaseEnd: string },
  ) {
    seq += 1;
    return {
      rentType: 'TENANT_RECEIVABLE',
      businessType: 'WHOLE',
      housingId: room.housingId,
      roomId: room.roomId,
      leaseStarttime: input.leaseStart,
      leaseEndtime: input.leaseEnd,
      leasePrice: input.rentPrice,
      depositMoney: '0.00',
      paymentMethod: 1,
      beforePostpone: 'ADVANCE',
      advanceDay: 15,
      giveDays: 0,
      addType: 0,
      priceUnit: 'PER_MONTH',
      applyEarnestDeduction: true,
      alignLandlord: false,
      tenantNature: 'PERSONAL',
      name: `${TEST_PREFIX}租客${seq}`,
      phone: `1390002${String(1100 + seq).slice(-4)}`,
    };
  }

  async function createPendingContract(
    room: { housingId: string; roomId: string },
    input: { rentPrice: string; leaseStart: string; leaseEnd: string },
  ) {
    const res = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: contractBody(room, input),
    });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return res.json.data?.id as string;
  }

  async function signContract(contractId: string) {
    const res = await req('POST', `/api/v1/contracts/${contractId}/sign`, {
      token: adminToken,
      body: { signMode: 'PAPER_UPLOAD', paperFileUrls: ['https://example.com/测试-勿用-B10-111-签约.pdf'] },
    });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
  }

  async function decideWithToken(token: string, approvalId: string, decision: 'APPROVE' | 'REJECT') {
    const detail = await req('GET', `/api/v1/approvals/${approvalId}`, { token });
    expect(detail.status, JSON.stringify(detail.json)).toBe(200);
    return req('POST', `/api/v1/approvals/${approvalId}/decision`, {
      token,
      body: { decision, comment: `${TEST_PREFIX} ${decision}`, version: detail.json.data.version },
    });
  }

  async function decide(approvalId: string, decision: 'APPROVE' | 'REJECT') {
    return decideWithToken(adminToken, approvalId, decision);
  }

  async function getBill(billId: string) {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financeBill.findUniqueOrThrow({ where: { id: billId } }),
    );
  }

  async function setBillRealAmount(billId: string, amount: string) {
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.financeBill.update({ where: { id: billId }, data: { realAmount: amount } });
      await tx.financeBillItem.updateMany({ where: { billId }, data: { realAmount: amount } });
    });
  }

  async function collectDepositInCash(billId: string, tradeAmount: string) {
    const before = await getBill(billId);
    expect(before.billStatus).toBe('PENDING');
    const settled = await req('POST', `/api/v1/finance/bills/${billId}/settle`, {
      token: adminToken,
      headers: { 'idempotency-key': `b10-111-cash-${billId}` },
      body: {
        paymentMethodCode: 'cash',
        tradeAmount,
        transactionAt: new Date().toISOString(),
        evidencePictureUrls: [],
        version: before.version,
      },
    });
    expect(settled.status, JSON.stringify(settled.json)).toBe(200);
    createdFlowIds.push(settled.json.data.id as string);
    expect(settled.json.data).toMatchObject({ paymentMethodCode: 'cash', tradeAmount });
    return getBill(billId);
  }

  async function settleDepositInCash(billId: string) {
    const bill = await collectDepositInCash(billId, '1000.00');
    expect(bill.billStatus).toBe('SETTLED');
    expect(bill.realAmount.toFixed(2)).toBe('1000.00');
    expect(bill.debtAmount.toFixed(2)).toBe('0.00');
  }

  async function financeListsForBill(billCode: string) {
    const url = `/api/v1/finance/bills?sourceType=DEPOSIT_EARNEST&keyword=${encodeURIComponent(billCode)}`;
    const received = await req('GET', `${url}&quickFilter=PAID_RECV`, { token: adminToken });
    const pending = await req('GET', `${url}&quickFilter=PENDING_RECV`, { token: adminToken });
    expect(received.status, JSON.stringify(received.json)).toBe(200);
    expect(pending.status, JSON.stringify(pending.json)).toBe(200);
    return { received: received.json.data, pending: pending.json.data };
  }

  async function expectFinanceListsBillAsReceived(bill: { id: string; billCode: string }) {
    const { received, pending } = await financeListsForBill(bill.billCode);
    expect(received).toContainEqual(expect.objectContaining({ id: bill.id, billStatus: 'SETTLED' }));
    expect(pending).not.toContainEqual(expect.objectContaining({ id: bill.id }));
  }

  async function getRoom(roomId: string) {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.room.findUniqueOrThrow({ where: { id: roomId } }),
    );
  }

  async function depositBillsOf(roomId: string) {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financeBill.findMany({
        where: { roomId, sourceType: 'DEPOSIT_EARNEST', deletedAt: null },
        orderBy: { id: 'asc' },
      }),
    );
  }

  async function contractBillsOf(contractId: string) {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financeBill.findMany({
        where: { contractId, deletedAt: null },
        include: { items: { orderBy: { id: 'asc' } } },
        orderBy: [{ billPeriodStart: 'asc' }, { createdAt: 'asc' }],
      }),
    );
  }

  async function refund(roomId: string, body: Record<string, unknown>) {
    return req('POST', `/api/v1/rooms/${roomId}/refund-deposit`, { token: adminToken, body });
  }

  async function balanceOf(roomId: string, billId: string) {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async tx => {
      const bill = await tx.financeBill.findUniqueOrThrow({ where: { id: billId } });
      const balance = await resolveEarnestRefundableInTx(tx, roomId, bill);
      return [balance.usedAmount.toFixed(2), balance.refundableAmount.toFixed(2)];
    });
  }

  function depositMaskedCoreSlice() {
    return {
      landlordFields: {
        landlordName: true,
        landlordPhone: false,
        purchasePrice: false,
        houseDeposit: false,
      },
      tenantFields: {
        tenantName: true,
        tenantPhone: false,
        leasePrice: true,
        tenantDeposit: false,
      },
      creatorSelfBypass: false,
      salesmanSelfBypass: false,
      butlerSelfBypass: false,
    };
  }

  async function createMaskedApprover(label: string): Promise<string> {
    const roleCode = `B111_${label}_${randomUUID().slice(0, 6)}`.toUpperCase();
    const pos = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode,
        roleName: `${TEST_PREFIX} 无金额审批人${label}`,
        dataRange: 'COMPANY',
        viewHousingDataMode: 1,
        authCodes: ['lease:housing:view', 'approval:business:view', 'approval:business:decide'],
        fieldMaskingConfig: {
          viewLeasePrice: true,
          viewHouseJoePrice: false,
          viewTenantsDepositMoney: false,
          viewHouseDepositMoney: false,
        },
        corePermissions: {
          WHOLE: depositMaskedCoreSlice(),
          JOINT: depositMaskedCoreSlice(),
          CENTRALIZED: depositMaskedCoreSlice(),
        },
        visibleRangePolicy: {
          viewRefineDataMode: 1,
          primaryScopeMode: 'ALL',
          canSeeCityIds: [DEMO_IDS.cityShanghai],
          canSeeStoreIds: [DEMO_IDS.storePudong],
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
    expect(pos.status, JSON.stringify(pos.json)).toBe(201);
    const positionId = pos.json.data?.id as string;
    createdPositionIds.push(positionId);

    const userId = randomUUID();
    const memberId = randomUUID();
    await tenantPrisma.runtime.userAccount.create({
      data: {
        id: userId,
        username: `${roleCode.toLowerCase()}@demo.local`,
        realName: `${TEST_PREFIX}无金额审批人${label}`,
        phoneEncrypted: `enc-${userId}`,
        phoneHash: `ph-${userId}`,
        phoneMasked: '139****0000',
        passwordHash: hashPassword(SEED_PASSWORD!),
        status: 'ACTIVE',
      },
    });
    createdUserIds.push(userId);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: memberId,
          companyId: DEMO_IDS.companyAlpha,
          userId,
          displayName: `${TEST_PREFIX}无金额审批人${label}`,
          userNumber: roleCode,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: DEMO_IDS.storePudong,
          positionId,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    createdMemberIds.push(memberId);

    const login = await req('POST', '/api/v1/auth/login', {
      body: {
        account: `${roleCode.toLowerCase()}@demo.local`,
        password: SEED_PASSWORD,
        companyId: DEMO_IDS.companyAlpha,
      },
    });
    expect(login.status, JSON.stringify(login.json)).toBe(200);
    const token = login.json.data?.tokens?.accessToken as string;
    const ctx = await req('PUT', '/api/v1/auth/work-context', {
      token,
      body: { mode: 'STORE', storeId: DEMO_IDS.storePudong },
    });
    expect([200, 201]).toContain(ctx.status);
    return token;
  }

  function firstRentBill(
    bills: Array<{
      billTerm: string | null;
      receivableAmount: Prisma.Decimal;
      items: Array<{ level2Code: string; amount: Prisma.Decimal; earnestMoney: Prisma.Decimal }>;
    }>,
  ) {
    return bills.find((b) => b.billTerm === '1/1期' || b.billTerm?.startsWith('1/'));
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(
      AppModule,
      new FastifyAdapter({ logger: false }),
      { logger: false },
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    tenantPrisma = app.get(TenantPrismaService);

    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.status).toBe(200);
    adminToken = login.json.data.tokens.accessToken;
    const setCtx = await req('PUT', '/api/v1/auth/work-context', {
      token: adminToken,
      body: { mode: 'COMPANY' },
    });
    expect([200, 201]).toContain(setCtx.status);

    originalGatePayload = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const config = await tx.businessRuleConfig.findUniqueOrThrow({ where: gateWhere });
      return config.rulePayload;
    });
  });

  afterAll(async () => {
    if (tenantPrisma) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        if (originalGatePayload !== undefined) {
          await tx.businessRuleConfig.update({
            where: gateWhere,
            data: { rulePayload: originalGatePayload as Prisma.InputJsonValue },
          });
        }
        const contracts = await tx.contractTreaty.findMany({
          where: { roomId: { in: createdRoomIds } },
          select: { id: true },
        });
        const contractIds = contracts.map((c) => c.id);
        const billRows = await tx.financeBill.findMany({
          where: {
            OR: [{ roomId: { in: createdRoomIds } }, ...(contractIds.length ? [{ contractId: { in: contractIds } }] : [])],
          },
          select: { id: true },
        });
        const billIds = billRows.map((b) => b.id);
        if (billIds.length > 0) {
          await tx.financeFlowAllocation.deleteMany({ where: { billId: { in: billIds } } });
          await tx.financeBillItem.deleteMany({ where: { billId: { in: billIds } } });
          await tx.roomDepositRecord.deleteMany({ where: { billId: { in: billIds } } });
          await tx.financeBill.deleteMany({ where: { id: { in: billIds } } });
        }
        if (createdFlowIds.length > 0) {
          await tx.financeFlowRecord.deleteMany({ where: { id: { in: createdFlowIds } } });
        }
        if (contractIds.length > 0) {
          await tx.contractRentStage.deleteMany({ where: { contractId: { in: contractIds } } });
          await tx.contractTreaty.deleteMany({ where: { id: { in: contractIds } } });
        }
        await tx.approvalInstance.deleteMany({ where: { bizEntityId: { in: createdRoomIds } } });
        await tx.room.deleteMany({ where: { id: { in: createdRoomIds } } });
        if (createdHousingIds.length > 0) {
          await tx.housing.deleteMany({ where: { id: { in: createdHousingIds } } });
        }
        if (createdMemberIds.length > 0) {
          await tx.companyMember.deleteMany({ where: { id: { in: createdMemberIds } } });
        }
        if (createdPositionIds.length > 0) {
          await tx.positionRole.deleteMany({ where: { id: { in: createdPositionIds } } });
        }
      });
      if (createdUserIds.length > 0) {
        await tenantPrisma.runtime.userAccount.deleteMany({ where: { id: { in: createdUserIds } } });
      }
    }
    await app?.close();
  });

  it('待签合同抵扣定金后全额退失败；正式签字后首期租金口径不变且不另生退款应付', async () => {
    await setGates({
      tenantsBefore: false,
      tenantsAfter: false,
      earnestRegister: false,
      earnestRefund: false,
    });
    const room = await createRoom('pending-deduct');
    const deposit = await registerDeposit(room.roomId, '1000.00');
    const depositBillId = deposit.billId!;

    const contractId = await createPendingContract(room, {
      rentPrice: '1000.00',
      leaseStart: '2026-12-01',
      leaseEnd: '2026-12-31',
    });

    const beforeSign = await contractBillsOf(contractId);
    const beforeFirst = firstRentBill(beforeSign);
    expect(beforeFirst, JSON.stringify(beforeSign)).toBeTruthy();
    expect(beforeFirst!.receivableAmount.toFixed(2)).toBe('0.00');
    const beforeRentItem = beforeFirst!.items.find((it) => it.level2Code === 'rent');
    expect(beforeRentItem?.amount.toFixed(2)).toBe('0.00');
    expect(beforeRentItem?.earnestMoney.toFixed(2)).toBe('1000.00');

    expect((await getRoom(room.roomId)).leaseState).toBe('RESERVED');
    const fullRefund = await refund(room.roomId, {
      earnestBillId: depositBillId,
      refundAmount: '1000.00',
      reason: `${TEST_PREFIX}待签抵扣后全额退`,
    });
    expect(fullRefund.status, JSON.stringify(fullRefund.json)).toBe(409);
    expect(fullRefund.json.error.code).toBe('CONFLICT');
    expect((await getBill(depositBillId)).billStatus).toBe('PENDING');
    expect((await getRoom(room.roomId)).leaseState).toBe('RESERVED');

    let depositBills = await depositBillsOf(room.roomId);
    expect(depositBills.filter((b) => b.tradeDirection === 'PAYABLE')).toHaveLength(0);

    await signContract(contractId);
    expect((await getRoom(room.roomId)).leaseState).toBe('LEASED');

    const afterSign = await contractBillsOf(contractId);
    const afterFirst = firstRentBill(afterSign);
    expect(afterFirst, JSON.stringify(afterSign)).toBeTruthy();
    expect(afterFirst!.receivableAmount.toFixed(2)).toBe('0.00');
    const afterRentItem = afterFirst!.items.find((it) => it.level2Code === 'rent');
    expect(afterRentItem?.amount.toFixed(2)).toBe('0.00');
    expect(afterRentItem?.earnestMoney.toFixed(2)).toBe('1000.00');
    expect(afterRentItem?.earnestMoney.toFixed(2)).toBe(beforeRentItem?.earnestMoney.toFixed(2));

    depositBills = await depositBillsOf(room.roomId);
    expect(depositBills.filter((b) => b.tradeDirection === 'PAYABLE')).toHaveLength(0);
    expect((await getBill(depositBillId)).billStatus).toBe('PENDING');
  });

  it('签前审批驳回后再次登记合同只能抵扣剩余可退额，两份账单合计不超过定金', async () => {
    await setGates({
      tenantsBefore: true,
      tenantsAfter: false,
      earnestRegister: false,
      earnestRefund: false,
    });
    const room = await createRoom('repeated-deduction');
    const deposit = await registerDeposit(room.roomId, '1000.00');
    const depositBillId = deposit.billId!;

    const firstContractId = await createPendingContract(room, {
      rentPrice: '300.00',
      leaseStart: '2026-12-01',
      leaseEnd: '2026-12-31',
    });
    const firstApproval = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.approvalInstance.findFirstOrThrow({
        where: { bizEntityId: firstContractId, bizScene: 'TENANT_BEFORE_SIGN' },
      }),
    );
    const rejectBeforeSign = await decide(firstApproval.id, 'REJECT');
    expect(rejectBeforeSign.status, JSON.stringify(rejectBeforeSign.json)).toBe(200);

    const firstContract = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.contractTreaty.findUniqueOrThrow({ where: { id: firstContractId } }),
    );
    expect(firstContract.contractStatus).toBe('DRAFT');
    expect((await getRoom(room.roomId)).leaseState).toBe('RESERVED');

    const secondContractId = await createPendingContract(room, {
      rentPrice: '1000.00',
      leaseStart: '2026-12-01',
      leaseEnd: '2026-12-31',
    });
    const firstBills = await contractBillsOf(firstContractId);
    const secondBills = await contractBillsOf(secondContractId);
    const firstRent = firstRentBill(firstBills);
    const secondRent = firstRentBill(secondBills);
    const firstApplied = firstRent?.items.find((it) => it.level2Code === 'rent')?.earnestMoney ?? new Prisma.Decimal(0);
    const secondApplied = secondRent?.items.find((it) => it.level2Code === 'rent')?.earnestMoney ?? new Prisma.Decimal(0);

    expect(firstApplied.toFixed(2)).toBe('300.00');
    expect(secondApplied.toFixed(2)).toBe('700.00');
    expect(firstApplied.plus(secondApplied).toFixed(2)).toBe('1000.00');
    expect(secondRent?.receivableAmount.toFixed(2)).toBe('300.00');
    expect((await getBill(depositBillId)).receivableAmount.toFixed(2)).toBe('1000.00');
    expect((await getRoom(room.roomId)).leaseState).toBe('RESERVED');
    expect(await balanceOf(room.roomId, depositBillId)).toEqual(['1000.00', '0.00']);
    const penny = await refund(room.roomId, {
      earnestBillId: depositBillId, refundAmount: '0.01', reason: `${TEST_PREFIX}-347-两份合同已抵尽`,
    });
    expect(penny.status).toBe(409);
    expect(penny.json.error).toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('可退额') });
    expect((await depositBillsOf(room.roomId)).filter(b => b.tradeDirection === 'PAYABLE')).toEqual([]);
  });

  it('租客签前预检返回剩余可退额，供不规则分期预览与保存共用同一口径', async () => {
    await setGates({
      tenantsBefore: true,
      tenantsAfter: false,
      earnestRegister: false,
      earnestRefund: false,
    });
    const room = await createRoom('precheck-refundable');
    const deposit = await registerDeposit(room.roomId, '1000.00');
    await setBillRealAmount(deposit.billId!, '1000.00');

    const contractId = await createPendingContract(room, {
      rentPrice: '300.00',
      leaseStart: '2026-12-01',
      leaseEnd: '2026-12-31',
    });
    const approval = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.approvalInstance.findFirstOrThrow({
        where: { bizEntityId: contractId, bizScene: 'TENANT_BEFORE_SIGN' },
      }),
    );
    expect((await decide(approval.id, 'REJECT')).status).toBe(200);

    const precheck = await req('GET', `/api/v1/rooms/${room.roomId}/sign-precheck`, { token: adminToken });
    expect(precheck.status, JSON.stringify(precheck.json)).toBe(200);
    const depositInfo = (precheck.json.data.availableDeposits as Array<Record<string, unknown>>)[0];
    expect(depositInfo.amount).toBe('1000.00');
    expect(depositInfo.paidAmount).toBe('1000.00');
    expect(depositInfo.refundableAmount).toBe('700.00');
    expect(precheck.json.data.leaseState).toBe('RESERVED');
  });

  it('未收款定金标记坏账后，预检抵扣额为零，保存不规则分期应收 1000 元', async () => {
    await setGates({ tenantsBefore: false, tenantsAfter: false, earnestRegister: false });
    const room = await createRoom('bad-debt-irregular');
    const deposit = await registerDeposit(room.roomId, '1000.00');
    const depositBillId = deposit.billId!;
    const bill = await getBill(depositBillId);
    expect(bill.billStatus).toBe('PENDING');
    expect(bill.realAmount.toFixed(2)).toBe('0.00');

    const marked = await req('PATCH', `/api/v1/finance/bills/${depositBillId}`, {
      token: adminToken,
      body: { version: bill.version, isBadDebt: true, badDebtRemark: `${TEST_PREFIX} 标记坏账` },
    });
    expect(marked.status, JSON.stringify(marked.json)).toBe(200);

    const precheck = await req('GET', `/api/v1/rooms/${room.roomId}/sign-precheck`, { token: adminToken });
    expect(precheck.status, JSON.stringify(precheck.json)).toBe(200);
    expect(precheck.json.data.leaseState).toBe('RESERVED');
    expect(precheck.json.data.availableDeposits).toEqual([
      expect.objectContaining({
        id: depositBillId,
        billStatus: 'BAD_DEBT',
        amount: '1000.00',
        paidAmount: '0.00',
        refundableAmount: '0.00',
      }),
    ]);

    const leaseStart = '2026-12-01';
    const leaseEnd = '2026-12-31';
    const registered = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: {
        ...contractBody(room, { rentPrice: '1000.00', leaseStart, leaseEnd }),
        paymentMethod: -1,
        irregularPayList: [{ payCount: 1, startDate: leaseStart, endDate: leaseEnd, dueDate: leaseStart, stageAmount: '1000.00' }],
      },
    });
    expect(registered.status, JSON.stringify(registered.json)).toBe(201);
    const rentBill = firstRentBill(await contractBillsOf(registered.json.data.id as string));
    expect(rentBill?.items.find((item) => item.level2Code === 'rent')?.earnestMoney.toFixed(2)).toBe('0.00');
    expect(rentBill?.receivableAmount.toFixed(2)).toBe('1000.00');
  });

  it('直接退款金额大于可退额拒绝且原应收完好；剩余可退额仍可按口径退', async () => {
    await setGates({ tenantsBefore: false, tenantsAfter: false, earnestRegister: false, earnestRefund: false });
    const room = await createRoom('direct-over');
    const deposit = await registerDeposit(room.roomId, '1000.00');
    const depositBillId = deposit.billId!;

    const contractId = await createPendingContract(room, {
      rentPrice: '300.00',
      leaseStart: '2026-12-01',
      leaseEnd: '2026-12-31',
    });

    const tooMuch = await refund(room.roomId, {
      earnestBillId: depositBillId,
      refundAmount: '1000.00',
      reason: `${TEST_PREFIX}直接退款超过可退额`,
    });
    expect(tooMuch.status, JSON.stringify(tooMuch.json)).toBe(409);
    expect(tooMuch.json.error.code).toBe('CONFLICT');
    expect((await getBill(depositBillId)).billStatus).toBe('PENDING');
    expect((await getBill(depositBillId)).receivableAmount.toFixed(2)).toBe('1000.00');
    expect((await getRoom(room.roomId)).leaseState).toBe('RESERVED');
    expect((await depositBillsOf(room.roomId)).filter((b) => b.tradeDirection === 'PAYABLE')).toHaveLength(0);

    const remaining = await refund(room.roomId, {
      earnestBillId: depositBillId,
      refundAmount: '700.00',
      reason: `${TEST_PREFIX}退剩余可退额`,
    });
    expect(remaining.status, JSON.stringify(remaining.json)).toBe(200);
    expect(remaining.json.data.mode).toBe('DIRECT_REFUNDED');
    const payables = (await depositBillsOf(room.roomId)).filter((b) => b.tradeDirection === 'PAYABLE');
    expect(payables).toHaveLength(1);
    expect(payables[0].receivableAmount.toFixed(2)).toBe('700.00');

    // 首期抵扣 300 元，定金原单尚未收到这 300 元。
    const retainedBill = await getBill(depositBillId);
    expect(retainedBill.billStatus).toBe('PENDING');
    expect(retainedBill.isInvalid).toBe(false);
    expect(retainedBill.receivableAmount.toFixed(2)).toBe('300.00');
    expect(retainedBill.realAmount.toFixed(2)).toBe('0.00');
    expect(retainedBill.debtAmount.toFixed(2)).toBe('300.00');
    expect((await getRoom(room.roomId)).leaseState).toBe('RESERVED');
    const contractRent = firstRentBill(await contractBillsOf(contractId));
    expect(contractRent?.items.find((it) => it.level2Code === 'rent')?.earnestMoney.toFixed(2)).toBe('300.00');

    // 已保留的 300 不能再退一次。
    const refundRetainedAgain = await refund(room.roomId, {
      earnestBillId: depositBillId,
      refundAmount: '300.00',
      reason: `${TEST_PREFIX}已用额不得重复退`,
    });
    expect(refundRetainedAgain.status, JSON.stringify(refundRetainedAgain.json)).toBe(409);
  });

  it('直接退款少退 200 再退 500：保留未退余额，原单实收仍与 1000 收款流水一致', async () => {
    await setGates({ tenantsBefore: false, tenantsAfter: false, earnestRegister: false, earnestRefund: false });
    const room = await createRoom('direct-partial');
    const deposit = await registerDeposit(room.roomId, '1000.00');
    const depositBillId = deposit.billId!;
    await settleDepositInCash(depositBillId);

    const contractId = await createPendingContract(room, {
      rentPrice: '300.00',
      leaseStart: '2026-12-01',
      leaseEnd: '2026-12-31',
    });

    const firstRefund = await refund(room.roomId, {
      earnestBillId: depositBillId,
      refundAmount: '200.00',
      reason: `${TEST_PREFIX}直接退款先退200`,
    });
    expect(firstRefund.status, JSON.stringify(firstRefund.json)).toBe(200);
    expect(firstRefund.json.data.mode).toBe('DIRECT_REFUNDED');

    let bill = await getBill(depositBillId);
    expect(bill.billStatus).toBe('SETTLED');
    expect(bill.isInvalid).toBe(false);
    expect(bill.receivableAmount.toFixed(2)).toBe('800.00');
    expect(bill.realAmount.toFixed(2)).toBe('1000.00');
    expect(bill.debtAmount.toFixed(2)).toBe('0.00');
    await expectFinanceListsBillAsReceived(bill);
    expect((await getRoom(room.roomId)).leaseState).toBe('RESERVED');

    let payables = (await depositBillsOf(room.roomId)).filter((b) => b.tradeDirection === 'PAYABLE');
    expect(payables.map((b) => b.receivableAmount.toFixed(2))).toEqual(['200.00']);

    const secondRefund = await refund(room.roomId, {
      earnestBillId: depositBillId,
      refundAmount: '500.00',
      reason: `${TEST_PREFIX}直接退款再退500`,
    });
    expect(secondRefund.status, JSON.stringify(secondRefund.json)).toBe(200);
    expect(secondRefund.json.data.mode).toBe('DIRECT_REFUNDED');

    bill = await getBill(depositBillId);
    expect(bill.billStatus).toBe('SETTLED');
    expect(bill.isInvalid).toBe(false);
    expect(bill.receivableAmount.toFixed(2)).toBe('300.00');
    expect(bill.realAmount.toFixed(2)).toBe('1000.00');
    expect(bill.debtAmount.toFixed(2)).toBe('0.00');
    expect((await getRoom(room.roomId)).leaseState).toBe('RESERVED');
    const contractRent = firstRentBill(await contractBillsOf(contractId));
    expect(contractRent?.items.find((it) => it.level2Code === 'rent')?.earnestMoney.toFixed(2)).toBe('300.00');

    payables = (await depositBillsOf(room.roomId)).filter((b) => b.tradeDirection === 'PAYABLE');
    expect(payables.map((b) => b.receivableAmount.toFixed(2)).sort()).toEqual(['200.00', '500.00']);

    const noMore = await refund(room.roomId, {
      earnestBillId: depositBillId,
      refundAmount: '100.00',
      reason: `${TEST_PREFIX}退完剩余后不得再退`,
    });
    expect(noMore.status, JSON.stringify(noMore.json)).toBe(409);
  });

  it('批准退款少退 200 再退 500：两步都只按实际退款额记账', async () => {
    await setGates({ tenantsBefore: false, tenantsAfter: false, earnestRegister: false, earnestRefund: true });
    const room = await createRoom('approve-partial');
    const deposit = await registerDeposit(room.roomId, '1000.00');
    const depositBillId = deposit.billId!;
    await settleDepositInCash(depositBillId);

    const contractId = await createPendingContract(room, {
      rentPrice: '300.00',
      leaseStart: '2026-12-01',
      leaseEnd: '2026-12-31',
    });

    const firstSubmit = await refund(room.roomId, {
      earnestBillId: depositBillId,
      refundAmount: '200.00',
      reason: `${TEST_PREFIX}批准退款先退200`,
    });
    expect(firstSubmit.status, JSON.stringify(firstSubmit.json)).toBe(200);
    const firstApprove = await decide(firstSubmit.json.data.approvalId as string, 'APPROVE');
    expect(firstApprove.status, JSON.stringify(firstApprove.json)).toBe(200);

    let bill = await getBill(depositBillId);
    expect(bill.billStatus).toBe('SETTLED');
    expect(bill.receivableAmount.toFixed(2)).toBe('800.00');
    expect(bill.realAmount.toFixed(2)).toBe('1000.00');
    expect(bill.debtAmount.toFixed(2)).toBe('0.00');
    await expectFinanceListsBillAsReceived(bill);
    expect((await getRoom(room.roomId)).leaseState).toBe('RESERVED');

    const secondSubmit = await refund(room.roomId, {
      earnestBillId: depositBillId,
      refundAmount: '500.00',
      reason: `${TEST_PREFIX}批准退款再退500`,
    });
    expect(secondSubmit.status, JSON.stringify(secondSubmit.json)).toBe(200);
    const secondApprove = await decide(secondSubmit.json.data.approvalId as string, 'APPROVE');
    expect(secondApprove.status, JSON.stringify(secondApprove.json)).toBe(200);

    bill = await getBill(depositBillId);
    expect(bill.billStatus).toBe('SETTLED');
    expect(bill.receivableAmount.toFixed(2)).toBe('300.00');
    expect(bill.realAmount.toFixed(2)).toBe('1000.00');
    expect(bill.debtAmount.toFixed(2)).toBe('0.00');
    expect((await getRoom(room.roomId)).leaseState).toBe('RESERVED');
    const contractRent = firstRentBill(await contractBillsOf(contractId));
    expect(contractRent?.items.find((it) => it.level2Code === 'rent')?.earnestMoney.toFixed(2)).toBe('300.00');

    const payables = (await depositBillsOf(room.roomId)).filter((b) => b.tradeDirection === 'PAYABLE');
    expect(payables.map((b) => b.receivableAmount.toFixed(2)).sort()).toEqual(['200.00', '500.00']);
  });

  describe.each([
    { mode: '直接退款', needsApproval: false },
    { mode: '批准退款', needsApproval: true },
  ])('$mode（部分现金收款后抵扣 300 元）', ({ needsApproval }) => {
    async function prepareDeposit(cashAmount: string) {
      await setGates({ tenantsBefore: false, tenantsAfter: false, earnestRegister: false, earnestRefund: needsApproval });
      const room = await createRoom('partial-cash');
      const deposit = await registerDeposit(room.roomId, '1000.00');
      const bill = await collectDepositInCash(deposit.billId!, cashAmount);
      expect(bill.billStatus).toBe('PARTIAL');
      expect(bill.realAmount.toFixed(2)).toBe(cashAmount);
      const contractId = await createPendingContract(room, {
        rentPrice: '300.00',
        leaseStart: '2026-12-01',
        leaseEnd: '2026-12-31',
      });
      return { roomId: room.roomId, billId: bill.id, contractId };
    }

    async function completeRefund(roomId: string, billId: string, refundAmount: string) {
      const submitted = await refund(roomId, { earnestBillId: billId, refundAmount, reason: `${TEST_PREFIX}部分收款后退款` });
      expect(submitted.status, JSON.stringify(submitted.json)).toBe(200);
      expect(submitted.json.data.mode).toBe(needsApproval ? 'PENDING_APPROVAL' : 'DIRECT_REFUNDED');
      if (needsApproval) {
        const approved = await decide(submitted.json.data.approvalId, 'APPROVE');
        expect(approved.status, JSON.stringify(approved.json)).toBe(200);
      }
      const payables = (await depositBillsOf(roomId)).filter((b) => b.tradeDirection === 'PAYABLE');
      expect(payables.map((b) => b.receivableAmount.toFixed(2))).toEqual([refundAmount]);
      return getBill(billId);
    }

    it.each([
      { refundAmount: '700.00', receivable: '300.00', debt: '200.00' },
      { refundAmount: '200.00', receivable: '800.00', debt: '700.00' },
    ])('实收 100 元后退 $refundAmount 元，欠款 $debt 元仍列入待收', async ({ refundAmount, receivable, debt }) => {
      const { roomId, billId, contractId } = await prepareDeposit('100.00');
      const bill = await completeRefund(roomId, billId, refundAmount);
      expect(bill.billStatus).toBe('PARTIAL');
      expect(bill.isInvalid).toBe(false);
      expect(bill.receivableAmount.toFixed(2)).toBe(receivable);
      expect(bill.realAmount.toFixed(2)).toBe('100.00');
      expect(bill.debtAmount.toFixed(2)).toBe(debt);
      const { received, pending } = await financeListsForBill(bill.billCode);
      expect(pending).toContainEqual(expect.objectContaining({ id: billId, billStatus: 'PARTIAL' }));
      expect(received).not.toContainEqual(expect.objectContaining({ id: billId }));
      expect((await getRoom(roomId)).leaseState).toBe('RESERVED');
      const rent = firstRentBill(await contractBillsOf(contractId));
      expect(rent?.items.find((item) => item.level2Code === 'rent')?.earnestMoney.toFixed(2)).toBe('300.00');
    });

    it('实收 300 元后退 700 元，欠款刚好归零并列入已收', async () => {
      const { roomId, billId } = await prepareDeposit('300.00');
      const bill = await completeRefund(roomId, billId, '700.00');
      expect(bill.receivableAmount.toFixed(2)).toBe('300.00');
      expect(bill.realAmount.toFixed(2)).toBe('300.00');
      expect(bill.debtAmount.toFixed(2)).toBe('0.00');
      expect(bill.billStatus).toBe('SETTLED');
      await expectFinanceListsBillAsReceived(bill);
    });

    it.each([
      { refundAmount: '200.00', receivable: '800.00', debt: '500.00' },
      { refundAmount: '700.00', receivable: '300.00', debt: '0.00' },
    ])('已标坏账再退 $refundAmount 元，欠款 $debt 元且保留坏账状态', async ({ refundAmount, receivable, debt }) => {
      const { roomId, billId } = await prepareDeposit('300.00');
      const before = await getBill(billId);
      const marked = await req('PATCH', `/api/v1/finance/bills/${billId}`, {
        token: adminToken,
        body: { version: before.version, isBadDebt: true, badDebtRemark: `${TEST_PREFIX}退款前标记坏账` },
      });
      expect(marked.status, JSON.stringify(marked.json)).toBe(200);
      const bill = await completeRefund(roomId, billId, refundAmount);
      expect(bill.isBadDebt).toBe(true);
      expect(bill.billStatus).toBe('BAD_DEBT');
      expect(bill.receivableAmount.toFixed(2)).toBe(receivable);
      expect(bill.realAmount.toFixed(2)).toBe('300.00');
      expect(bill.debtAmount.toFixed(2)).toBe(debt);
    });
  });

  it('批准退款按审批时的真实可退额重新核对：提交后被抵扣的金额不得照样付', async () => {
    await setGates({ tenantsBefore: false, tenantsAfter: false, earnestRegister: false, earnestRefund: true });
    const room = await createRoom('approve-over');
    const deposit = await registerDeposit(room.roomId, '1000.00');
    const depositBillId = deposit.billId!;

    const submitted = await refund(room.roomId, {
      earnestBillId: depositBillId,
      refundAmount: '1000.00',
      reason: `${TEST_PREFIX}先按全额提交退款`,
    });
    expect(submitted.status, JSON.stringify(submitted.json)).toBe(200);
    expect(submitted.json.data.mode).toBe('PENDING_APPROVAL');
    const approvalId = submitted.json.data.approvalId as string;

    // 提交后、审批前签约按这笔定金抵扣 300，真实可退额只剩 700。
    await createPendingContract(room, {
      rentPrice: '300.00',
      leaseStart: '2026-12-01',
      leaseEnd: '2026-12-31',
    });

    const approve = await decide(approvalId, 'APPROVE');
    expect(approve.status, JSON.stringify(approve.json)).toBe(409);
    expect(approve.json.error.code).toBe('CONFLICT');
    expect(JSON.stringify(approve.json)).not.toContain('700.00');

    expect((await getBill(depositBillId)).billStatus).toBe('PENDING');
    expect((await getBill(depositBillId)).receivableAmount.toFixed(2)).toBe('1000.00');
    expect((await getRoom(room.roomId)).leaseState).toBe('RESERVED');
    const bills = await depositBillsOf(room.roomId);
    expect(bills.filter((b) => b.tradeDirection === 'PAYABLE')).toHaveLength(0);

    const approval = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.approvalInstance.findUniqueOrThrow({ where: { id: approvalId } }),
    );
    expect(approval.auditStatus).toBe('PENDING');
  });

  it('批准退款退剩余可退额时同样保留已用应收且不放房', async () => {
    await setGates({ tenantsBefore: false, tenantsAfter: false, earnestRegister: false, earnestRefund: true });
    const room = await createRoom('approve-remaining');
    const deposit = await registerDeposit(room.roomId, '1000.00');
    const depositBillId = deposit.billId!;

    const contractId = await createPendingContract(room, {
      rentPrice: '300.00',
      leaseStart: '2026-12-01',
      leaseEnd: '2026-12-31',
    });

    const submitted = await refund(room.roomId, {
      earnestBillId: depositBillId,
      refundAmount: '700.00',
      reason: `${TEST_PREFIX}批准退剩余可退额`,
    });
    expect(submitted.status, JSON.stringify(submitted.json)).toBe(200);
    expect(submitted.json.data.mode).toBe('PENDING_APPROVAL');
    const approve = await decide(submitted.json.data.approvalId as string, 'APPROVE');
    expect(approve.status, JSON.stringify(approve.json)).toBe(200);

    const payables = (await depositBillsOf(room.roomId)).filter((b) => b.tradeDirection === 'PAYABLE');
    expect(payables).toHaveLength(1);
    expect(payables[0].receivableAmount.toFixed(2)).toBe('700.00');
    const retainedBill = await getBill(depositBillId);
    expect(retainedBill.billStatus).toBe('PENDING');
    expect(retainedBill.isInvalid).toBe(false);
    expect(retainedBill.receivableAmount.toFixed(2)).toBe('300.00');
    expect(retainedBill.realAmount.toFixed(2)).toBe('0.00');
    expect(retainedBill.debtAmount.toFixed(2)).toBe('300.00');
    expect((await getRoom(room.roomId)).leaseState).toBe('RESERVED');
    const contractRent = firstRentBill(await contractBillsOf(contractId));
    expect(contractRent?.items.find((it) => it.level2Code === 'rent')?.earnestMoney.toFixed(2)).toBe('300.00');
  });

  it('无金额查看权限的审批人批准超额退款时，文案不得泄露精确可退额', async () => {
    await setGates({ tenantsBefore: false, tenantsAfter: false, earnestRegister: false, earnestRefund: true });
    const maskedToken = await createMaskedApprover('mask');
    const room = await createRoom('masked-approve');
    const deposit = await registerDeposit(room.roomId, '1000.00');
    const depositBillId = deposit.billId!;

    const submitted = await refund(room.roomId, {
      earnestBillId: depositBillId,
      refundAmount: '1000.00',
      reason: `${TEST_PREFIX}遮罩审批人超额退款`,
    });
    expect(submitted.status, JSON.stringify(submitted.json)).toBe(200);
    const approvalId = submitted.json.data.approvalId as string;

    await createPendingContract(room, {
      rentPrice: '300.00',
      leaseStart: '2026-12-01',
      leaseEnd: '2026-12-31',
    });

    const list = await req(
      'GET',
      `/api/v1/rooms?businessType=WHOLE&keyword=${encodeURIComponent(room.doorNumber)}&pageSize=50`,
      { token: maskedToken },
    );
    expect(list.status, JSON.stringify(list.json)).toBe(200);
    const row = (list.json.data as Array<Record<string, unknown>>).find((item) => item.id === room.roomId);
    expect(row).toBeTruthy();
    expect(row!.earnestAmount).toBe('***');

    const blocked = await decideWithToken(maskedToken, approvalId, 'APPROVE');
    expect(blocked.status, JSON.stringify(blocked.json)).toBe(409);
    expect(blocked.json.error.code).toBe('CONFLICT');
    expect(blocked.json.error.message).toContain('可退额');
    expect(JSON.stringify(blocked.json)).not.toContain('700.00');
    expect(JSON.stringify(blocked.json)).not.toContain(depositBillId);

    expect((await getBill(depositBillId)).billStatus).toBe('PENDING');
    expect((await getRoom(room.roomId)).leaseState).toBe('RESERVED');
  });

  it('登记驳回不得把已抵扣定金作废再退；未抵扣定金仍按原口径作废释放', async () => {
    await setGates({ tenantsBefore: false, tenantsAfter: false, earnestRegister: true, earnestRefund: true });
    const usedRoom = await createRoom('reject-used');
    const usedDeposit = await registerDeposit(usedRoom.roomId, '1000.00');
    const usedBillId = usedDeposit.billId!;
    await createPendingContract(usedRoom, {
      rentPrice: '1000.00',
      leaseStart: '2026-12-01',
      leaseEnd: '2026-12-31',
    });

    const rejectUsed = await decide(usedDeposit.approvalId!, 'REJECT');
    expect(rejectUsed.status, JSON.stringify(rejectUsed.json)).toBe(200);
    expect((await getBill(usedBillId)).billStatus).toBe('PENDING');
    expect((await getRoom(usedRoom.roomId)).leaseState).toBe('RESERVED');
    const stillFullRefund = await refund(usedRoom.roomId, {
      earnestBillId: usedBillId,
      refundAmount: '1000.00',
      reason: `${TEST_PREFIX}登记驳回后不得退已用额`,
    });
    expect(stillFullRefund.status, JSON.stringify(stillFullRefund.json)).toBe(409);
    expect((await depositBillsOf(usedRoom.roomId)).filter((b) => b.tradeDirection === 'PAYABLE')).toHaveLength(0);

    const unusedRoom = await createRoom('reject-unused');
    const unusedDeposit = await registerDeposit(unusedRoom.roomId, '600.00');
    const unusedBillId = unusedDeposit.billId!;
    const rejectUnused = await decide(unusedDeposit.approvalId!, 'REJECT');
    expect(rejectUnused.status, JSON.stringify(rejectUnused.json)).toBe(200);
    expect((await getBill(unusedBillId)).billStatus).toBe('CANCELLED');
    expect((await getRoom(unusedRoom.roomId)).leaseState).toBe('VACANT');
    expect((await depositBillsOf(unusedRoom.roomId)).filter((b) => b.tradeDirection === 'PAYABLE')).toHaveLength(0);
  });

  describe('同房历史定金逐份归属（SKU-204）', () => {
    const label = `347-${randomUUID().slice(0, 8)}`;
    const prefix = `${TEST_PREFIX}-${label}-`;
    const companyId = DEMO_IDS.companyAlpha;
    const storeId = DEMO_IDS.storePudong;
    const epoch = new Date('2026-11-01T00:00:00.000Z');
    const term = { rentPrice: '1000.00', leaseStart: '2026-12-01', leaseEnd: '2026-12-31' };
    afterEach(async () => {
      const { cleanup } = await import(path.resolve(__dirname, '../../../scripts/post-deploy/cleanup-fixtures.mjs'));
      expect(await tenantPrisma.withTenant(companyId, tx => cleanup(tx, { prefix, housingIds: [] }))).toBeTruthy();
    });

    async function setup(options: { registerApproval?: boolean; refundApproval?: boolean; activeB?: boolean } = {}) {
      await setGates({ tenantsBefore: false, tenantsAfter: false, earnestRegister: !!options.registerApproval,
        earnestRefund: !!options.refundApproval, requirePropertyVerifyBeforeSign: false });
      const room = await createRoom(label);
      const a = await registerDeposit(room.roomId, '1000.00', prefix);
      const b = await tenantPrisma.withTenant(companyId, async tx => {
        await tx.financeBill.update({ where: { id: a.billId! }, data: { createdAt: epoch } });
        const item = await tx.financeBillItem.findFirstOrThrow({ where: { billId: a.billId! } });
        const billCode = `${room.doorNumber}-乙`;
        return tx.financeBill.create({ data: {
          companyId, storeId, roomId: room.roomId, housingId: room.housingId, billCode, createdAt: epoch, tradeDate: epoch,
          sourceType: 'DEPOSIT_EARNEST', tradeDirection: 'RECEIVABLE', counterpartyType: 'TENANT', counterpartyName: billCode,
          receivableAmount: '1000.00', debtAmount: '1000.00', billStatus: options.activeB ? 'PENDING' : 'CANCELLED',
          isInvalid: !options.activeB, items: { create: {
            companyId, billItemCode: `${billCode}-行`, feeSubjectId: item.feeSubjectId, level1Code: item.level1Code,
            level2Code: item.level2Code, tradeDirection: 'RECEIVABLE', itemTradeDate: epoch, amount: '1000.00',
          } },
        } });
      });
      return { ...room, aId: a.billId!, bId: b.id, approvalId: a.approvalId };
    }

    type RoomHistory = Awaited<ReturnType<typeof setup>>;
    // 直接准备已结束的历史合同及其未取消的周期行；不占用房间、不触发新签约流程。
    async function addRent(room: RoomHistory, extras: Prisma.InputJsonValue | typeof Prisma.JsonNull,
      amount = '300.00', offsetMs = 1) {
      const createdAt = new Date(epoch.getTime() + offsetMs);
      const code = `${prefix}${++seq}`;
      return tenantPrisma.withTenant(companyId, async tx => {
        const phone = '13900000347';
        const contract = await tx.contractTreaty.create({ data: {
          companyId, storeId, housingId: room.housingId, roomId: room.roomId, contractNo: code,
          rentType: 'TENANT_RECEIVABLE', businessType: 'WHOLE', contractType: 'PAPER_ARCHIVE',
          contractStatus: 'SETTLED_CLOSED', signStatus: 'SIGNED', createdAt, contractExtrasJson: extras,
          propertyAddressSnapshot: room.doorNumber, houseCodeSnapshot: room.doorNumber,
          counterpartyNameSnapshot: `${prefix}历史租客`, counterpartyPhoneEncrypted: encryptPii(phone),
          counterpartyPhoneHash: hmacBlindIndex(phone), counterpartyPhoneMasked: maskPhone(phone),
          contractStart: epoch, contractEnd: epoch, rentPrice: amount,
        } });
        const subject = await tx.feeSubject.findFirstOrThrow({ where: { groupCode: '121', subjectCode: 'rent' } });
        return tx.financeBill.create({ data: {
          companyId, storeId, housingId: room.housingId, roomId: room.roomId, contractId: contract.id,
          billCode: code, billTerm: '1/1期', sourceType: 'CONTRACT_CYCLE', tradeDirection: 'RECEIVABLE',
          counterpartyType: 'TENANT', counterpartyName: `${prefix}历史租客`, tradeDate: epoch,
          receivableAmount: '0.00', debtAmount: '0.00', billStatus: 'SETTLED',
          items: { create: { companyId, billItemCode: `${code}-租金`, feeSubjectId: subject.id,
            level1Code: subject.groupCode, level2Code: subject.subjectCode, tradeDirection: 'RECEIVABLE',
            itemTradeDate: epoch, amount: '0.00', earnestMoney: amount } },
        }, include: { items: true } });
      });
    }

    const rentB = (room: RoomHistory) => addRent(room, { earnestDeductionBillId: room.bId });
    const payables = async (roomId: string) => (await depositBillsOf(roomId))
      .filter(b => b.tradeDirection === 'PAYABLE').map(b => b.receivableAmount.toFixed(2));
    const refundA = (room: RoomHistory, amount: string) => refund(room.roomId, {
      earnestBillId: room.aId, refundAmount: amount, reason: `${prefix}退甲`, refundAccountName: `${prefix}定金客`,
    });

    it('按原单 ID 查归属；两笔均有效时预检不给余额、抵扣签约和退款仍拒绝', async () => {
      const room = await setup({ activeB: true });
      await rentB(room);
      expect(await balanceOf(room.roomId, room.bId)).toEqual(['300.00', '700.00']);
      expect(await balanceOf(room.roomId, room.aId)).toEqual(['0.00', '1000.00']);
      const precheck = await req('GET', `/api/v1/rooms/${room.roomId}/sign-precheck`, { token: adminToken });
      expect(precheck.status).toBe(200);
      expect(precheck.json.data.availableDeposits.map((b: { id: string; refundableAmount: string }) =>
        [b.id, b.refundableAmount]).sort()).toEqual([[room.aId, '0.00'], [room.bId, '0.00']].sort());
      const registered = await req('POST', '/api/v1/contracts/register-tenant', {
        token: adminToken, body: { ...contractBody(room, term), name: `${prefix}新租客` },
      });
      const returned = await refundA(room, '100.00');
      for (const blocked of [registered, returned]) {
        expect(blocked.status).toBe(409);
        expect(blocked.json.error).toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('多笔有效定金') });
      }
      expect(await payables(room.roomId)).toEqual([]);
    });

    it.each(['直退', '提交审批', '提交后补乙再批准'])('%s：乙的抵租不占用甲的 1000.00', async mode => {
      const room = await setup({ refundApproval: mode !== '直退' });
      let history = mode === '提交后补乙再批准' ? null : await rentB(room);
      const over = await refundA(room, '1000.01');
      expect(over.status).toBe(409);
      expect(over.json.error).toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('可退额') });
      expect(await payables(room.roomId)).toEqual([]);
      const submitted = await refundA(room, '1000.00');
      expect(submitted.status).toBe(200);
      expect(submitted.json.data.mode).toBe(mode === '直退' ? 'DIRECT_REFUNDED' : 'PENDING_APPROVAL');
      if (mode !== '直退') {
        expect(await payables(room.roomId)).toEqual([]);
        expect((await getBill(room.aId)).billStatus).toBe('PENDING');
        expect((await getRoom(room.roomId)).leaseState).toBe('RESERVED');
        history ??= await rentB(room);
        expect((await decide(submitted.json.data.approvalId, 'APPROVE')).status).toBe(200);
      }
      expect(await payables(room.roomId)).toEqual(['1000.00']);
      expect((await getBill(room.aId)).billStatus).toBe('CANCELLED');
      expect((await getRoom(room.roomId)).leaseState).toBe('VACANT');
      expect((await getBill(room.bId)).billStatus).toBe('CANCELLED');
      expect(await contractBillsOf(history!.contractId!)).toEqual([history]);
    });

    it('预检：仅甲有效，甲的 ID、已收与可退额正确', async () => {
      const room = await setup();
      await rentB(room);
      const res = await req('GET', `/api/v1/rooms/${room.roomId}/sign-precheck`, { token: adminToken });
      expect(res.status).toBe(200);
      expect(res.json.data).toMatchObject({ blockers: [], leaseState: 'RESERVED', availableDeposits: [
        { id: room.aId, amount: '1000.00', paidAmount: '0.00', refundableAmount: '1000.00' },
      ] });
    });

    it('试算：首期抵甲 1000.00，单期净应收为零', async () => {
      const room = await setup();
      await rentB(room);
      const res = await req('POST', '/api/v1/contracts/preview-bills', { token: adminToken, body: contractBody(room, term) });
      expect(res.status).toBe(200);
      expect(res.json.data).toMatchObject({ earnestDeduction: '1000.00', totalReceivable: '0.00',
        stages: [{ earnestDeducted: '1000.00', netPayableOrReceivable: '0.00' }] });
    });

    it('不经预览直接保存：合同标记甲，实存首期净额和抵租额正确', async () => {
      const room = await setup();
      await rentB(room);
      const res = await req('POST', '/api/v1/contracts/register-tenant', {
        token: adminToken, body: { ...contractBody(room, term), name: `${prefix}新租客` },
      });
      expect(res.status).toBe(201);
      const id = res.json.data.id;
      const contract = await tenantPrisma.withTenant(companyId, tx => tx.contractTreaty.findUniqueOrThrow({ where: { id } }));
      expect(contract.contractExtrasJson).toMatchObject({ earnestDeductionBillId: room.aId });
      const bills = await contractBillsOf(id);
      expect(bills.map(b => [b.billTerm, b.receivableAmount.toFixed(2)])).toEqual([['1/1期', '0.00']]);
      expect(bills[0].items.map(i => [i.level2Code, i.earnestMoney.toFixed(2), i.amount.toFixed(2)]))
        .toEqual([['rent', '1000.00', '0.00']]);
    });

    it('驳回绑定甲的登记：仅甲作废，乙及房间仍保留', async () => {
      const room = await setup({ registerApproval: true, activeB: true });
      const history = await rentB(room);
      const b = await getBill(room.bId);
      expect((await decide(room.approvalId!, 'REJECT')).status).toBe(200);
      expect((await getBill(room.aId)).billStatus).toBe('CANCELLED');
      expect(await getBill(room.bId)).toEqual(b);
      expect(await contractBillsOf(history.contractId!)).toEqual([history]);
      expect((await getRoom(room.roomId)).leaseState).toBe('RESERVED');
      expect(await payables(room.roomId)).toEqual([]);
    });

    it('两份绑甲的合同已抵尽，后续明确绑乙 50.01 不增加甲的已用', async () => {
      const room = await setup();
      await addRent(room, { earnestDeductionBillId: room.aId }, '300.00', 1);
      await addRent(room, { earnestDeductionBillId: room.aId }, '700.00', 2);
      await addRent(room, { earnestDeductionBillId: room.bId }, '50.01', 3);
      expect(await balanceOf(room.roomId, room.aId)).toEqual(['1000.00', '0.00']);
    });

    it('混合归属：早于原单的甲 100.01、同刻旧约 200.02、更晚的乙 300.04', async () => {
      const room = await setup();
      await addRent(room, { earnestDeductionBillId: room.aId }, '100.01', -1);
      await addRent(room, {}, '200.02', 0);
      await addRent(room, { earnestDeductionBillId: room.bId }, '300.04', 1);
      expect(await balanceOf(room.roomId, room.aId)).toEqual(['300.03', '699.97']);
    });

    it.each(['缺键', '字段 null', 'JSON null', '标量', '数组'])('%s：早一刻不抵，同刻或晚一刻抵 300.00', async kind => {
      const room = await setup();
      const extras = { '缺键': {}, '字段 null': { earnestDeductionBillId: null }, 'JSON null': Prisma.JsonNull,
        '标量': 42, '数组': [{ earnestDeductionBillId: room.bId }] }[kind]!;
      const old = await addRent(room, extras, '300.00', -1);
      expect(await balanceOf(room.roomId, room.aId)).toEqual(['0.00', '1000.00']);
      for (const ms of [0, 1]) {
        await tenantPrisma.withTenant(companyId, tx => tx.contractTreaty.update({
          where: { id: old.contractId! }, data: { createdAt: new Date(epoch.getTime() + ms) },
        }));
        expect(await balanceOf(room.roomId, room.aId)).toEqual(['300.00', '700.00']);
        const over = await refundA(room, '700.01');
        expect(over.status).toBe(409);
        expect(over.json.error).toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('可退额') });
        expect(await payables(room.roomId)).toEqual([]);
      }
    });

    it('明确绑甲虽早仍计；已删合同、已删周期单、已取消周期单均不计', async () => {
      const room = await setup();
      const marker = { earnestDeductionBillId: room.aId };
      await addRent(room, marker, '300.00', -1);
      const deletedContract = await addRent(room, marker);
      const deletedBill = await addRent(room, marker);
      const cancelledBill = await addRent(room, marker);
      await tenantPrisma.withTenant(companyId, async tx => {
        await tx.contractTreaty.update({ where: { id: deletedContract.contractId! }, data: { deletedAt: epoch } });
        await tx.financeBill.update({ where: { id: deletedBill.id }, data: { deletedAt: epoch } });
        await tx.financeBill.update({ where: { id: cancelledBill.id }, data: { billStatus: 'CANCELLED' } });
      });
      expect(await balanceOf(room.roomId, room.aId)).toEqual(['300.00', '700.00']);
    });
  });
});

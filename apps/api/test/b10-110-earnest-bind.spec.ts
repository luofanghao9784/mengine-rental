import 'reflect-metadata';
import path from 'node:path';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Prisma } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { ContractService } from '../src/modules/contract/contract.service';
import { resolveCurrentEarnestReceivableInTx } from '../src/modules/property/earnest-deposit.helper';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const SEED_PASSWORD = process.env.E2E_SEED_PASSWORD;
if (!SEED_PASSWORD) throw new Error('E2E_SEED_PASSWORD must be set for b10-110-earnest-bind.spec.ts');

const TEST_PREFIX = '测试-勿用-B10-110';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ApiResult = { status: number; json: any };

describe('第 9 批 9.6 后续：退定金绑定预订身份与当前定金（B10-110）', () => {
  let app: NestFastifyApplication;
  let tenantPrisma: TenantPrismaService;
  let contractService: ContractService;
  let adminToken = '';
  let seq = 0;
  const createdHousingIds: string[] = [];
  const createdRoomIds: string[] = [];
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
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    opts?: { token?: string; body?: unknown },
  ): Promise<ApiResult> {
    const res = await app.inject({
      method,
      url,
      headers: {
        ...(opts?.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts?.body ? { 'content-type': 'application/json' } : {}),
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

  async function registerDeposit(roomId: string, amount: string) {
    const res = await req('POST', `/api/v1/rooms/${roomId}/register-deposit`, {
      token: adminToken,
      body: {
        counterpartyName: `${TEST_PREFIX}定金客`,
        counterpartyPhone: '13900021001',
        depositAmount: amount,
        expectedMoveInDate: '2026-12-20',
        remark: `${TEST_PREFIX}定金绑定`,
      },
    });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    return res.json.data as { billId: string | null; approvalId: string | null };
  }

  async function createDepositRecord(roomId: string, amount: string) {
    const res = await req('POST', `/api/v1/rooms/${roomId}/deposit-records`, {
      token: adminToken,
      body: {
        depositAmount: amount,
        depositAt: '2026-12-01T10:00:00.000Z',
        validUntil: '2026-12-31',
        paymentMode: 'OFFLINE',
        customerName: `${TEST_PREFIX}客户`,
        idType: '身份证',
        idNumber: '310101199001011234',
        contractStart: '2026-12-05',
        customerPhone: '13900021002',
        leaseTermCode: 'ONE_YEAR',
        agreedRent: '2800.00',
        paymentMethodCode: 'quarterly',
        agreedDeposit: '5600.00',
        salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
        giftDays: 0,
        contractEnd: '2027-12-04',
        remark: `${TEST_PREFIX}添加定金`,
      },
    });
    return res;
  }

  async function decide(approvalId: string, decision: 'APPROVE' | 'REJECT') {
    const detail = await req('GET', `/api/v1/approvals/${approvalId}`, { token: adminToken });
    expect(detail.status, JSON.stringify(detail.json)).toBe(200);
    return req('POST', `/api/v1/approvals/${approvalId}/decision`, {
      token: adminToken,
      body: { decision, comment: `${TEST_PREFIX} ${decision}`, version: detail.json.data.version },
    });
  }

  async function getBill(billId: string) {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financeBill.findUniqueOrThrow({ where: { id: billId } }),
    );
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

  async function refund(roomId: string, body: Record<string, unknown>) {
    return req('POST', `/api/v1/rooms/${roomId}/refund-deposit`, { token: adminToken, body });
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
    contractService = app.get(ContractService);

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
        if (createdRoomIds.length > 0) {
          const billRows = await tx.financeBill.findMany({
            where: { roomId: { in: createdRoomIds } },
            select: { id: true },
          });
          const billIds = billRows.map((b) => b.id);
          if (billIds.length > 0) {
            await tx.financeFlowAllocation.deleteMany({ where: { billId: { in: billIds } } });
            await tx.financeBillItem.deleteMany({ where: { billId: { in: billIds } } });
            await tx.roomDepositRecord.deleteMany({ where: { billId: { in: billIds } } });
            await tx.financeBill.deleteMany({ where: { id: { in: billIds } } });
          }
          await tx.approvalInstance.deleteMany({ where: { bizEntityId: { in: createdRoomIds } } });
          await tx.room.deleteMany({ where: { id: { in: createdRoomIds } } });
        }
        if (createdHousingIds.length > 0) {
          await tx.housing.deleteMany({ where: { id: { in: createdHousingIds } } });
        }
      });
    }
    await app?.close();
  });

  it('表单打开后甲登记被驳回、乙重新预订：提交不得改绑乙的账单', async () => {
    await setGates({ earnestRegister: true, earnestRefund: true });
    const { roomId } = await createRoom('submit');

    const jia = await registerDeposit(roomId, '100.00');
    expect(jia.billId).toBeTruthy();
    expect(jia.approvalId).toBeTruthy();
    const jiaBillId = jia.billId!;

    // 经办人此时打开甲的退款表单，表单携带甲的定金应收身份。
    expect((await getBill(jiaBillId)).billStatus).toBe('PENDING');

    const rejectJia = await decide(jia.approvalId!, 'REJECT');
    expect(rejectJia.status, JSON.stringify(rejectJia.json)).toBe(200);
    expect((await getBill(jiaBillId)).billStatus).toBe('CANCELLED');
    expect((await getRoom(roomId)).leaseState).toBe('VACANT');

    const yi = await registerDeposit(roomId, '60.00');
    const yiBillId = yi.billId!;
    expect(yiBillId).not.toBe(jiaBillId);
    expect((await getRoom(roomId)).leaseState).toBe('RESERVED');

    const missingIdentity = await refund(roomId, {
      refundAmount: '100.00',
      reason: `${TEST_PREFIX}缺少定金身份`,
    });
    expect(missingIdentity.status, JSON.stringify(missingIdentity.json)).toBe(400);

    const staleSubmit = await refund(roomId, {
      earnestBillId: jiaBillId,
      refundAmount: '100.00',
      reason: `${TEST_PREFIX}甲已驳回后仍用旧表单提交`,
    });
    expect(staleSubmit.status, JSON.stringify(staleSubmit.json)).toBe(409);
    expect(staleSubmit.json.error.code).toBe('CONFLICT');

    const refundApprovalCount = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.approvalInstance.count({
        where: { bizScene: 'EARNEST_REFUND', bizEntityId: roomId },
      }),
    );
    expect(refundApprovalCount).toBe(0);

    expect((await getRoom(roomId)).leaseState).toBe('RESERVED');
    expect((await getBill(yiBillId)).billStatus).toBe('PENDING');
    const bills = await depositBillsOf(roomId);
    expect(bills.filter((b) => b.tradeDirection === 'RECEIVABLE' && b.billStatus !== 'CANCELLED').map((b) => b.id)).toEqual([
      yiBillId,
    ]);
    expect(bills.filter((b) => b.tradeDirection === 'PAYABLE')).toHaveLength(0);
  });

  it('已提交的甲退款在乙重新预订后审批：不得作废乙应收、释放乙房间或给甲建应付', async () => {
    await setGates({ earnestRegister: true, earnestRefund: true });
    const { roomId } = await createRoom('submitted');

    const jia = await registerDeposit(roomId, '100.00');
    const jiaBillId = jia.billId!;
    expect(jia.approvalId).toBeTruthy();

    const submitted = await refund(roomId, {
      earnestBillId: jiaBillId,
      refundAmount: '100.00',
      reason: `${TEST_PREFIX}甲正常提交退款`,
    });
    expect(submitted.status, JSON.stringify(submitted.json)).toBe(200);
    expect(submitted.json.data.mode).toBe('PENDING_APPROVAL');
    expect(submitted.json.data.earnestBillId).toBe(jiaBillId);
    const refundApprovalId = submitted.json.data.approvalId as string;

    const rejectJia = await decide(jia.approvalId!, 'REJECT');
    expect(rejectJia.status, JSON.stringify(rejectJia.json)).toBe(200);
    expect((await getBill(jiaBillId)).billStatus).toBe('CANCELLED');

    const yi = await registerDeposit(roomId, '60.00');
    const yiBillId = yi.billId!;
    expect((await getRoom(roomId)).leaseState).toBe('RESERVED');

    const staleApprove = await decide(refundApprovalId, 'APPROVE');
    expect(staleApprove.status, JSON.stringify(staleApprove.json)).toBe(409);
    expect(staleApprove.json.error.code).toBe('CONFLICT');

    expect((await getRoom(roomId)).leaseState).toBe('RESERVED');
    expect((await getBill(yiBillId)).billStatus).toBe('PENDING');
    const bills = await depositBillsOf(roomId);
    expect(bills.filter((b) => b.tradeDirection === 'RECEIVABLE' && b.billStatus !== 'CANCELLED').map((b) => b.id)).toEqual([
      yiBillId,
    ]);
    expect(bills.filter((b) => b.tradeDirection === 'PAYABLE')).toHaveLength(0);

    const refundApproval = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.approvalInstance.findUniqueOrThrow({ where: { id: refundApprovalId } }),
    );
    expect(refundApproval.auditStatus).toBe('PENDING');
  });

  it('审批闸门关闭时直接退款也绑定当前定金，不得改绑重订后的账单', async () => {
    await setGates({ earnestRegister: true, earnestRefund: false });
    const { roomId } = await createRoom('direct');

    const jia = await registerDeposit(roomId, '100.00');
    const jiaBillId = jia.billId!;
    const rejectJia = await decide(jia.approvalId!, 'REJECT');
    expect(rejectJia.status, JSON.stringify(rejectJia.json)).toBe(200);
    expect((await getBill(jiaBillId)).billStatus).toBe('CANCELLED');

    await setGates({ earnestRegister: false, earnestRefund: false });
    const yi = await registerDeposit(roomId, '60.00');
    const yiBillId = yi.billId!;
    expect((await getRoom(roomId)).leaseState).toBe('RESERVED');

    const staleDirect = await refund(roomId, {
      earnestBillId: jiaBillId,
      refundAmount: '100.00',
      reason: `${TEST_PREFIX}直接退款旧表单`,
    });
    expect(staleDirect.status, JSON.stringify(staleDirect.json)).toBe(409);
    expect(staleDirect.json.error.code).toBe('CONFLICT');
    expect((await getRoom(roomId)).leaseState).toBe('RESERVED');
    expect((await getBill(yiBillId)).billStatus).toBe('PENDING');

    const direct = await refund(roomId, {
      earnestBillId: yiBillId,
      refundAmount: '60.00',
      reason: `${TEST_PREFIX}直接退款当前定金`,
    });
    expect(direct.status, JSON.stringify(direct.json)).toBe(200);
    expect(direct.json.data.mode).toBe('DIRECT_REFUNDED');
    expect(direct.json.data.earnestBillId).toBe(yiBillId);
    expect((await getBill(yiBillId)).billStatus).toBe('CANCELLED');
    expect((await getRoom(roomId)).leaseState).toBe('VACANT');

    const bills = await depositBillsOf(roomId);
    const payables = bills.filter((b) => b.tradeDirection === 'PAYABLE');
    expect(payables).toHaveLength(1);
    expect(payables[0].receivableAmount.toFixed(2)).toBe('60.00');
  });

  it('同房第二笔定金在建账前拒绝，当前定金与唯一应收一致', async () => {
    await setGates({ earnestRegister: false, earnestRefund: true });
    const { roomId, doorNumber } = await createRoom('second');

    const first = await createDepositRecord(roomId, '1000.00');
    expect(first.status, JSON.stringify(first.json)).toBe(201);
    const firstBillId = first.json.data.billId as string;

    const second = await createDepositRecord(roomId, '60.00');
    expect(second.status, JSON.stringify(second.json)).toBe(409);
    expect(second.json.error.code).toBe('CONFLICT');

    const secondViaRegister = await req('POST', `/api/v1/rooms/${roomId}/register-deposit`, {
      token: adminToken,
      body: {
        counterpartyName: `${TEST_PREFIX}第二笔客`,
        counterpartyPhone: '13900021003',
        depositAmount: '60.00',
        expectedMoveInDate: '2026-12-21',
      },
    });
    expect(secondViaRegister.status, JSON.stringify(secondViaRegister.json)).toBe(409);

    const bills = await depositBillsOf(roomId);
    const receivables = bills.filter((b) => b.tradeDirection === 'RECEIVABLE' && b.billStatus !== 'CANCELLED');
    expect(receivables).toHaveLength(1);
    expect(receivables[0].id).toBe(firstBillId);
    expect(receivables[0].receivableAmount.toFixed(2)).toBe('1000.00');

    const list = await req('GET', `/api/v1/rooms?businessType=WHOLE&keyword=${encodeURIComponent(doorNumber)}&pageSize=50`, {
      token: adminToken,
    });
    expect(list.status, JSON.stringify(list.json)).toBe(200);
    const row = (list.json.data as Array<Record<string, unknown>>).find((r) => r.id === roomId);
    expect(row).toBeTruthy();
    expect(row!.earnestBillId).toBe(firstBillId);
    expect(row!.earnestAmount).toBe('1000.00');

    const deduction = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      (contractService as unknown as {
        getRoomEarnestDeductionInTx: (tx: unknown, roomId: string) => Promise<string>;
      }).getRoomEarnestDeductionInTx(tx, roomId),
    );
    expect(deduction).toBe('1000.00');
  });

  it('历史同房多笔有效定金：签约抵扣与退款都不按创建时间猜测', async () => {
    await setGates({ earnestRegister: false, earnestRefund: true });
    const { roomId, doorNumber } = await createRoom('ambiguous');

    const first = await createDepositRecord(roomId, '100.00');
    expect(first.status, JSON.stringify(first.json)).toBe(201);
    const firstBillId = first.json.data.billId as string;

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const room = await tx.room.findUniqueOrThrow({ where: { id: roomId } });
      await tx.financeBill.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          billCode: `${TEST_PREFIX}-AMB-${Date.now().toString().slice(-6)}`,
          storeId: room.storeId,
          housingId: room.housingId,
          roomId,
          sourceType: 'DEPOSIT_EARNEST',
          tradeDirection: 'RECEIVABLE',
          counterpartyType: 'TENANT',
          counterpartyName: `${TEST_PREFIX}历史第二笔`,
          propertyAddressSnapshot: `${TEST_PREFIX}历史归属歧义`,
          houseCodeSnapshot: room.houseCode,
          billTerm: '定金 补记',
          tradeDate: new Date(),
          receivableAmount: '60.00',
          realAmount: '0.00',
          debtAmount: '60.00',
          billStatus: 'PENDING',
        },
      });
    });

    const deduction = tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      (contractService as unknown as {
        getRoomEarnestDeductionInTx: (tx: unknown, roomId: string) => Promise<string>;
      }).getRoomEarnestDeductionInTx(tx, roomId),
    );
    await expect(deduction).rejects.toMatchObject({ message: expect.stringContaining('多笔') });

    const ambiguousRefund = await refund(roomId, {
      earnestBillId: firstBillId,
      refundAmount: '100.00',
      reason: `${TEST_PREFIX}历史多笔不猜归属`,
    });
    expect(ambiguousRefund.status, JSON.stringify(ambiguousRefund.json)).toBe(409);
    expect(ambiguousRefund.json.error.code).toBe('CONFLICT');

    const list = await req('GET', `/api/v1/rooms?businessType=WHOLE&keyword=${encodeURIComponent(doorNumber)}&pageSize=50`, {
      token: adminToken,
    });
    expect(list.status, JSON.stringify(list.json)).toBe(200);
    const row = (list.json.data as Array<Record<string, unknown>>).find((r) => r.id === roomId);
    expect(row).toBeTruthy();
    expect(row!.earnestBillId).toBeNull();
    expect(row!.earnestAmount).toBeNull();
    const bills = await depositBillsOf(roomId);
    expect(bills.filter((b) => b.tradeDirection === 'PAYABLE')).toHaveLength(0);
  });

  it('当前唯一应收为坏账/逾期时签约抵扣为 0，仅 PENDING/PARTIAL/SETTLED 参与抵扣', async () => {
    await setGates({ earnestRegister: false, earnestRefund: true });
    const { roomId } = await createRoom('deduct-status');

    const created = await createDepositRecord(roomId, '120.00');
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const billId = created.json.data.billId as string;

    const deduction = () =>
      tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        (contractService as unknown as {
          getRoomEarnestDeductionInTx: (tx: unknown, roomId: string) => Promise<string>;
        }).getRoomEarnestDeductionInTx(tx, roomId),
      );

    const setBillStatus = (status: 'PENDING' | 'OVERDUE' | 'PARTIAL' | 'SETTLED' | 'BAD_DEBT') =>
      tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.financeBill.update({ where: { id: billId }, data: { billStatus: status } }),
      );

    for (const status of ['PENDING', 'PARTIAL', 'SETTLED'] as const) {
      await setBillStatus(status);
      expect(await deduction(), status).toBe('120.00');
    }

    for (const status of ['OVERDUE', 'BAD_DEBT'] as const) {
      await setBillStatus(status);
      expect(await deduction(), status).toBe('0.00');
    }

    // 抵扣取额归零，但“当前定金身份”仍认这笔唯一的非 CANCELLED 应收，绑定口径不回退。
    const currentEarnest = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      resolveCurrentEarnestReceivableInTx(tx, roomId),
    );
    expect(currentEarnest?.id).toBe(billId);
    expect(currentEarnest?.billStatus).toBe('BAD_DEBT');

    const bills = await depositBillsOf(roomId);
    expect(bills.filter((b) => b.tradeDirection === 'RECEIVABLE' && b.billStatus !== 'CANCELLED')).toHaveLength(1);
  });
});
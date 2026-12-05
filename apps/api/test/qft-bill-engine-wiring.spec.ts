import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import * as jwt from 'jsonwebtoken';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { generateContractRentStages, hashPassword, toDecimal, toMoneyStr } from '@mengine/domain-rules';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { ContractService } from '../src/modules/contract/contract.service';
import { computeCheckoutDeposit } from '../src/modules/contract/checkout-finalizer';
import { getEarnestUsedAmountInTx } from '../src/modules/property/earnest-deposit.helper';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const SEED_PASSWORD = process.env.E2E_SEED_PASSWORD;
if (!SEED_PASSWORD) throw new Error('E2E_SEED_PASSWORD must be set for qft-bill-engine-wiring.spec.ts');

const TEST_PREFIX = '测试-勿用';

// 测试内的 JSON 响应结构随断言展开，统一用 any 读取字段。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ApiResult = { status: number; json: any };

describe('第4批 4.2b：全房通账单引擎接入登记租客、登记房东、续约、退房', () => {
  let app: NestFastifyApplication;
  let tenantPrisma: TenantPrismaService;
  let contractService: ContractService;
  let adminToken = '';
  let adminSessionId: string | undefined;
  let communityId = '';
  let seq = 0;
  let readOnlyDepositToken = '';
  let fullMoneyToken = '';
  const createdHousingIds: string[] = [];
  const createdPositionIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdMemberIds: string[] = [];
  const createdApprovalIds: string[] = [];
  const reversalIds: string[] = [];

  async function req(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    opts?: { token?: string; body?: unknown; headers?: Record<string, string> },
  ): Promise<ApiResult> {
    const res = await app.inject({
      method,
      url,
      headers: {
        ...(opts?.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts?.body ? { 'content-type': 'application/json' } : {}),
        ...(opts?.headers ?? {}),
      },
      payload: opts?.body ? JSON.stringify(opts.body) : undefined,
    });
    const text = res.body;
    return { status: res.statusCode, json: text ? JSON.parse(text) : {} };
  }

  function nextPhone(): string {
    seq += 1;
    return `1390001${String(seq).padStart(4, '0')}`;
  }

  function coreSlice(rentVisible: boolean, depositVisible: boolean) {
    return {
      landlordFields: {
        landlordName: true,
        landlordPhone: false,
        purchasePrice: rentVisible,
        houseDeposit: depositVisible,
      },
      tenantFields: {
        tenantName: true,
        tenantPhone: false,
        leasePrice: rentVisible,
        tenantDeposit: depositVisible,
      },
      creatorSelfBypass: false,
      salesmanSelfBypass: false,
      butlerSelfBypass: false,
    };
  }

  function visibleRange(storeIds: string[]) {
    return {
      viewRefineDataMode: 1,
      primaryScopeMode: 'ALL',
      canSeeCityIds: [],
      canSeeStoreIds: storeIds,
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
    };
  }

  async function createStaff(input: {
    roleCode: string;
    roleName: string;
    rentVisible: boolean;
    depositVisible: boolean;
    authCodes?: string[];
  }): Promise<string> {
    const pos = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: input.roleCode,
        roleName: input.roleName,
        dataRange: 'STORE',
        viewHousingDataMode: 1,
        authCodes: input.authCodes ?? ['contract:treaty:view', 'contract:treaty:create', 'contract:treaty:sign'],
        fieldMaskingConfig: {
          viewLeasePrice: input.rentVisible,
          viewHouseJoePrice: input.rentVisible,
          viewTenantsDepositMoney: input.depositVisible,
          viewHouseDepositMoney: input.depositVisible,
        },
        corePermissions: {
          WHOLE: coreSlice(input.rentVisible, input.depositVisible),
          JOINT: coreSlice(input.rentVisible, input.depositVisible),
          CENTRALIZED: coreSlice(input.rentVisible, input.depositVisible),
        },
        visibleRangePolicy: visibleRange([DEMO_IDS.storePudong]),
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
        username: `${input.roleCode.toLowerCase()}@demo.local`,
        realName: input.roleName,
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
          displayName: input.roleName,
          userNumber: input.roleCode,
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
        account: `${input.roleCode.toLowerCase()}@demo.local`,
        password: SEED_PASSWORD,
        companyId: DEMO_IDS.companyAlpha,
      },
    });
    expect(login.status, JSON.stringify(login.json)).toBe(200);
    return login.json.data?.tokens?.accessToken as string;
  }

  async function createRoom(label: string): Promise<{ housingId: string; roomId: string }> {
    seq += 1;
    const created = await req('POST', '/api/v1/housings', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId,
        businessType: 'WHOLE',
        doorNumber: `${TEST_PREFIX}-${label}-${seq}`,
        houseCode: `${TEST_PREFIX}-${label}-${seq}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
      },
    });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const housingId = created.json.data?.id as string;
    const roomId = created.json.data?.rooms?.[0]?.id as string;
    createdHousingIds.push(housingId);
    return { housingId, roomId };
  }

  function tenantBody(room: { housingId: string; roomId: string }, overrides: Record<string, unknown>) {
    return {
      rentType: 'TENANT_RECEIVABLE',
      businessType: 'WHOLE',
      housingId: room.housingId,
      roomId: room.roomId,
      leaseStarttime: '2026-01-01',
      leaseEndtime: '2026-12-31',
      leasePrice: '3000.00',
      depositMoney: '3000.00',
      paymentMethod: 1,
      beforePostpone: 'ADVANCE',
      advanceDay: 15,
      giveDays: 0,
      addType: 0,
      priceUnit: 'PER_MONTH',
      applyEarnestDeduction: false,
      alignLandlord: false,
      tenantNature: 'PERSONAL',
      name: `${TEST_PREFIX} 租客${seq}`,
      phone: nextPhone(),
      ...overrides,
    };
  }

  async function registerTenant(room: { housingId: string; roomId: string }, overrides: Record<string, unknown>) {
    const res = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: tenantBody(room, overrides),
    });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return res.json.data?.id as string;
  }

  async function signContract(contractId: string) {
    const res = await req('POST', `/api/v1/contracts/${contractId}/sign`, {
      token: adminToken,
      body: { signMode: 'PAPER_UPLOAD', paperFileUrls: ['https://example.com/测试-勿用-签约.pdf'] },
    });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
  }

  async function loadBills(contractId: string) {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.financeBill.findMany({
        where: { contractId, deletedAt: null },
        include: { items: true, invoiceRecords: { orderBy: { id: 'asc' } } },
        orderBy: [{ billPeriodStart: 'asc' }, { createdAt: 'asc' }],
      }),
    );
  }

  async function loadStages(contractId: string) {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.contractRentStage.findMany({ where: { contractId }, orderBy: { payCount: 'asc' } }),
    );
  }

  function dateOnly(value: Date | null | undefined): string {
    return value ? value.toISOString().slice(0, 10) : '';
  }

  async function settleBill(billId: string, amount: string, version: number) {
    const res = await req('POST', `/api/v1/finance/bills/${billId}/settle`, {
      token: adminToken,
      headers: { 'idempotency-key': `qftwire-${randomUUID()}` },
      body: {
        paymentMethodCode: 'CASH',
        tradeAmount: amount,
        transactionAt: '2026-01-01T08:00:00.000Z',
        evidencePictureUrls: [],
        version,
      },
    });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(
      AppModule,
      new FastifyAdapter({ logger: false, bodyLimit: 20 * 1024 * 1024, maxParamLength: 2048 }),
      { logger: false },
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    tenantPrisma = app.get(TenantPrismaService);
    contractService = app.get(ContractService);

    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.status, JSON.stringify(login.json)).toBe(200);
    adminToken = login.json.data?.tokens?.accessToken as string;
    const claims = jwt.decode(adminToken);
    if (claims && typeof claims === 'object' && typeof claims.sid === 'string') adminSessionId = claims.sid;

    const community = await req('POST', '/api/v1/properties/communities', {
      token: adminToken,
      body: {
        cityId: DEMO_IDS.cityShanghai,
        communityName: `${TEST_PREFIX} 账单引擎小区-${Date.now().toString().slice(-6)}`,
        address: `${TEST_PREFIX} 示例路 1 号`,
      },
    });
    expect(community.status, JSON.stringify(community.json)).toBe(201);
    communityId = community.json.data?.id as string;

    fullMoneyToken = await createStaff({
      roleCode: `QFTW-FULL-${Date.now().toString().slice(-6)}`,
      roleName: `${TEST_PREFIX} 全金额`,
      rentVisible: true,
      depositVisible: true,
    });
    readOnlyDepositToken = await createStaff({
      roleCode: `QFTW-NODEP-${Date.now().toString().slice(-6)}`,
      roleName: `${TEST_PREFIX} 无押金权限`,
      rentVisible: true,
      depositVisible: false,
    });
  });

  afterAll(async () => {
    try {
      if (!tenantPrisma) return;

      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        // 只从本文件创建的房源追踪关联 ID，包括续约、重算作废和无合同的定金账单。
        const housingIds = { in: createdHousingIds };
        const rooms = await tx.room.findMany({ where: { housingId: housingIds }, select: { id: true } });
        const contracts = await tx.contractTreaty.findMany({ where: { housingId: housingIds }, select: { id: true } });
        const roomIds = { in: rooms.map(({ id }) => id) };
        const contractIds = { in: contracts.map(({ id }) => id) };
        const bills = await tx.financeBill.findMany({
          where: { OR: [{ housingId: housingIds }, { roomId: roomIds }, { contractId: contractIds }] },
          select: { id: true },
        });
        const billIds = { in: bills.map(({ id }) => id) };
        const flows = await tx.financeFlowRecord.findMany({
          where: { allocations: { some: { billId: billIds }, every: { billId: billIds } } },
          select: { id: true },
        });
        const flowIds = { in: [...flows.map(({ id }) => id), ...reversalIds] };

        // 审计日志是 append-only；只清理测试数据关联的 outbox 和审批。
        await tx.domainOutboxEvent.deleteMany({
          where: {
            OR: [
              { aggregateType: 'Housing', aggregateId: housingIds },
              { aggregateType: 'Room', aggregateId: roomIds },
              { aggregateType: 'ContractTreaty', aggregateId: contractIds },
              { aggregateType: 'FinanceBill', aggregateId: billIds },
              { aggregateType: 'FinanceFlowRecord', aggregateId: flowIds },
              { aggregateType: 'ApprovalInstance', aggregateId: { in: createdApprovalIds } },
            ],
          },
        });
        await tx.approvalInstance.deleteMany({
          where: { OR: [{ bizEntityType: 'ContractTreaty', bizEntityId: contractIds }, { id: { in: createdApprovalIds } }] },
        });
        await tx.financeFlowAllocation.deleteMany({ where: { billId: billIds } });
        await tx.financeFlowRecord.deleteMany({ where: { id: flowIds } });
        await tx.auditTodoAlert.deleteMany({ where: { entityType: 'FinanceBill', entityId: billIds } });
        await tx.invoiceRecord.deleteMany({ where: { billId: billIds } });
        // 账单明细和合同租金阶段由外键级联删除。
        await tx.financeBill.deleteMany({ where: { id: billIds } });
        await tx.contractTreaty.deleteMany({ where: { id: contractIds } });
        await tx.room.deleteMany({ where: { id: roomIds } });
        await tx.housing.deleteMany({ where: { id: housingIds } });

        // 录房消耗共用配额；只退回这些房源的扣减。
        const quotaDebitWhere = { bizRefType: 'Housing', bizRefId: housingIds, delta: { lt: 0 } };
        const quotaDebits = await tx.tenantQuotaTransaction.groupBy({
          by: ['ledgerId'],
          where: quotaDebitWhere,
          _sum: { delta: true },
        });
        for (const { ledgerId, _sum } of quotaDebits) {
          await tx.tenantQuotaLedger.update({
            where: { id: ledgerId },
            data: { usedAmount: { decrement: Math.abs(_sum.delta ?? 0) } },
          });
        }
        await tx.tenantQuotaTransaction.deleteMany({ where: quotaDebitWhere });

        if (communityId) await tx.propertyCommunity.deleteMany({ where: { id: communityId } });
        await tx.companyMember.deleteMany({ where: { id: { in: createdMemberIds } } });
        await tx.positionRole.deleteMany({ where: { id: { in: createdPositionIds } } });
        await tx.userAccount.deleteMany({ where: { id: { in: createdUserIds } } });
        if (adminSessionId) await tx.refreshSession.deleteMany({ where: { id: adminSessionId } });
      });
    } finally {
      await app?.close();
    }
  });

  it('登记租客 RC-01 月付：押金单列、13 张账单、预览/落库/权限逐一一致', async () => {
    const room = await createRoom('rc01');
    const body = tenantBody(room, {});
    const preview = await req('POST', '/api/v1/contracts/preview-bills', { token: adminToken, body });
    expect(preview.status, JSON.stringify(preview.json)).toBe(200);
    expect(preview.json.data.totalStages).toBe(12);
    expect(preview.json.data.depositBill).toEqual({
      name: '缴纳押金',
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      dueDate: '2026-01-01',
      amount: '3000.00',
    });
    expect(preview.json.data.totalRentAmount).toBe('36000.00');
    expect(preview.json.data.depositAmount).toBe('3000.00');
    expect(preview.json.data.totalAmount).toBe('39000.00');
    expect(preview.json.data.stages).toHaveLength(12);
    expect(preview.json.data.stages[0]?.depositAmount).toBe('0.00');
    expect(preview.json.data.stages[0]?.netPayableOrReceivable).toBe('3000.00');

    const contractId = await registerTenant(room, {});
    const bills = await loadBills(contractId);
    expect(bills).toHaveLength(13);

    const depositBill = bills[0]!;
    expect(depositBill.billTerm).toBe('押金');
    expect(depositBill.sourceType).toBe('CONTRACT_CYCLE');
    expect(depositBill.tradeDirection).toBe('RECEIVABLE');
    expect(dateOnly(depositBill.billPeriodStart)).toBe('2026-01-01');
    expect(dateOnly(depositBill.billPeriodEnd)).toBe('2026-12-31');
    expect(dateOnly(depositBill.tradeDate)).toBe('2026-01-01');
    expect(toMoneyStr(depositBill.receivableAmount)).toBe('3000.00');
    expect(toMoneyStr(depositBill.debtAmount)).toBe('3000.00');
    expect(depositBill.items).toHaveLength(1);
    expect(depositBill.items[0]?.level1Code).toBe('121');
    expect(depositBill.items[0]?.level2Code).toBe('deposit');
    expect(toMoneyStr(depositBill.items[0]!.amount)).toBe('3000.00');

    const rentBills = bills.slice(1);
    const expectedDueDates = [
      '2026-01-01',
      '2026-01-17',
      '2026-02-14',
      '2026-03-17',
      '2026-04-16',
      '2026-05-17',
      '2026-06-16',
      '2026-07-17',
      '2026-08-17',
      '2026-09-16',
      '2026-10-17',
      '2026-11-16',
    ];
    expect(rentBills.map((b) => b.billTerm)).toEqual(
      Array.from({ length: 12 }, (_, idx) => `${idx + 1}/12期`),
    );
    rentBills.forEach((bill, index) => {
      expect(toMoneyStr(bill.receivableAmount), `第 ${index + 1} 期应收`).toBe('3000.00');
      expect(dateOnly(bill.tradeDate), `第 ${index + 1} 期应收日`).toBe(expectedDueDates[index]);
      const depositItems = bill.items.filter((item) => item.level2Code === 'deposit');
      expect(depositItems, `第 ${index + 1} 期不应再带押金明细`).toHaveLength(0);
    });
    const total = rentBills.reduce((sum, bill) => sum.plus(toMoneyStr(bill.receivableAmount)), toDecimal(0)).plus(toMoneyStr(depositBill.receivableAmount));
    expect(toMoneyStr(total)).toBe('39000.00');

    const stages = await loadStages(contractId);
    expect(stages).toHaveLength(12);
    expect(stages[0]?.payCount).toBe(1);
    expect(dateOnly(stages[0]?.startDate)).toBe('2026-01-01');
    expect(dateOnly(stages[0]?.dueDate)).toBe('2026-01-01');
    expect(dateOnly(stages[11]?.startDate)).toBe('2026-12-01');
    expect(dateOnly(stages[11]?.dueDate)).toBe('2026-11-16');

    // 预览与落库逐项一致（押金单 + 12 期房租）。
    const persistedPreviewRows = bills.map((bill) => ({
      term: bill.billTerm,
      start: dateOnly(bill.billPeriodStart),
      end: dateOnly(bill.billPeriodEnd),
      due: dateOnly(bill.tradeDate),
      amount: toMoneyStr(bill.receivableAmount),
    }));
    const previewRows = [
      {
        term: '押金',
        start: preview.json.data.depositBill.startDate,
        end: preview.json.data.depositBill.endDate,
        due: preview.json.data.depositBill.dueDate,
        amount: preview.json.data.depositBill.amount,
      },
      ...preview.json.data.stages.map((s: { payCount: number; startDate: string; endDate: string; dueDate: string; stageTotalAmount: string }) => ({
        term: `${s.payCount}/12期`,
        start: s.startDate,
        end: s.endDate,
        due: s.dueDate,
        amount: s.stageTotalAmount,
      })),
    ];
    expect(persistedPreviewRows).toEqual(previewRows);

    // 押金权限：有权限 3000.00；无押金权限 ***（双向）。
    const fullPreview = await req('POST', '/api/v1/contracts/preview-bills', { token: fullMoneyToken, body });
    expect(fullPreview.status, JSON.stringify(fullPreview.json)).toBe(200);
    expect(fullPreview.json.data.depositBill.amount).toBe('3000.00');
    const noDepositPreview = await req('POST', '/api/v1/contracts/preview-bills', { token: readOnlyDepositToken, body });
    expect(noDepositPreview.status, JSON.stringify(noDepositPreview.json)).toBe(200);
    expect(noDepositPreview.json.data.depositBill.amount).toBe('***');
  });

  it('登记租客 RC-02 季付月末起租：链式 4 期与手写日期一致，押金单独立', async () => {
    const room = await createRoom('rc02');
    const contractId = await registerTenant(room, {
      leaseStarttime: '2026-01-31',
      leaseEndtime: '2027-01-30',
      paymentMethod: 3,
    });
    const bills = await loadBills(contractId);
    expect(bills).toHaveLength(5);
    expect(bills[0]?.billTerm).toBe('押金');
    expect(toMoneyStr(bills[0]!.receivableAmount)).toBe('3000.00');
    const rentBills = bills.slice(1);
    expect(rentBills.map((bill) => bill.billTerm)).toEqual(['1/4期', '2/4期', '3/4期', '4/4期']);
    expect(rentBills.map((bill) => [dateOnly(bill.billPeriodStart), dateOnly(bill.billPeriodEnd)])).toEqual([
      ['2026-01-31', '2026-04-29'],
      ['2026-04-30', '2026-07-29'],
      ['2026-07-30', '2026-10-29'],
      ['2026-10-30', '2027-01-30'],
    ]);
    expect(rentBills.map((bill) => dateOnly(bill.tradeDate))).toEqual([
      '2026-01-31',
      '2026-04-15',
      '2026-07-15',
      '2026-10-15',
    ]);
    expect(rentBills.map((bill) => toMoneyStr(bill.receivableAmount))).toEqual([
      '9000.00',
      '9000.00',
      '9000.00',
      '9000.00',
    ]);
  });

  it('登记租客押金 0：不生成押金单，只有房租期', async () => {
    const room = await createRoom('nodep');
    const contractId = await registerTenant(room, { depositMoney: '0.00' });
    const bills = await loadBills(contractId);
    expect(bills).toHaveLength(12);
    expect(bills.every((bill) => bill.billTerm !== '押金')).toBe(true);
    expect(bills[0]?.billTerm).toBe('1/12期');
  });

  it('登记房东：押金 0 只有房租期；押金 2000 多一张 PAYABLE 押金单', async () => {
    const createLandlordHousing = async (label: string, depositMoney: string) => {
      seq += 1;
      const res = await req('POST', '/api/v1/housings/register', {
        token: adminToken,
        body: {
          storeId: DEMO_IDS.storePudong,
          communityId,
          businessType: 'WHOLE',
          trustType: 'LEASED_FROM_LANDLORD',
          houseCode: `${TEST_PREFIX}-LD-${label}-${seq}`,
          doorNumber: `${TEST_PREFIX}-LD-${label}-${seq}`,
          roomCount: 1,
          defaultPricingAmount: '3000.00',
          landlordNature: 'PERSONAL',
          landlordName: `${TEST_PREFIX} 房东${seq}`,
          landlordPhone: nextPhone(),
          hostingStartTime: '2026-01-01',
          hostingEndTime: '2026-12-31',
          joePrice: '2000.00',
          depositMoney,
          paymentMethod: 1,
          advanceType: 'ADVANCE',
          advanceDays: 5,
        },
      });
      expect(res.status, JSON.stringify(res.json)).toBe(201);
      createdHousingIds.push(res.json.data?.id as string);
      return res.json.data as { id: string; landlordContractId: string; billCount: number };
    };

    const zero = await createLandlordHousing('zero', '0.00');
    const zeroContractId = zero.landlordContractId;
    const zeroBills = await loadBills(zeroContractId);
    expect(zeroBills).toHaveLength(12);
    expect(zeroBills.every((bill) => bill.billTerm !== '押金')).toBe(true);
    expect(zeroBills.map((bill) => dateOnly(bill.tradeDate)).slice(0, 3)).toEqual([
      '2026-01-01',
      '2026-01-27',
      '2026-02-24',
    ]);
    expect(zeroBills.map((bill) => toMoneyStr(bill.receivableAmount)).slice(0, 3)).toEqual([
      '2000.00',
      '2000.00',
      '2000.00',
    ]);
    expect(zero.billCount).toBe(12);

    const withDeposit = await createLandlordHousing('dep', '2000.00');
    const depContractId = withDeposit.landlordContractId;
    const depBills = await loadBills(depContractId);
    expect(depBills).toHaveLength(13);
    const depositBill = depBills.find((bill) => bill.billTerm === '押金');
    expect(depositBill).toBeTruthy();
    expect(depositBill!.sourceType).toBe('CONTRACT_CYCLE');
    expect(depositBill!.tradeDirection).toBe('PAYABLE');
    expect(dateOnly(depositBill!.billPeriodStart)).toBe('2026-01-01');
    expect(dateOnly(depositBill!.billPeriodEnd)).toBe('2026-12-31');
    expect(dateOnly(depositBill!.tradeDate)).toBe('2026-01-01');
    expect(toMoneyStr(depositBill!.receivableAmount)).toBe('2000.00');
    expect(depositBill!.items).toHaveLength(1);
    expect(depositBill!.items[0]?.level2Code).toBe('deposit');
    expect(withDeposit.billCount).toBe(13);

    // 房东预览同样返回押金单。
    const depPreview = await req('POST', '/api/v1/housings/preview-bills', {
      token: adminToken,
      body: {
        trustType: 'LEASED_FROM_LANDLORD',
        hostingStartTime: '2026-01-01',
        hostingEndTime: '2026-12-31',
        joePrice: '2000.00',
        depositMoney: '2000.00',
        paymentMethod: 1,
        beforePostpone: 'ADVANCE',
        advanceDay: 5,
      },
    });
    expect(depPreview.status, JSON.stringify(depPreview.json)).toBe(200);
    expect(depPreview.json.data.depositBill).toEqual({
      name: '缴纳押金',
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      dueDate: '2026-01-01',
      amount: '2000.00',
    });
  });

  it('登记房东 createContract 路径：账期/应付日全房通口径，押金 2000 单列 PAYABLE', async () => {
    const room = await createRoom('ld-contract');
    const res = await req('POST', '/api/v1/contracts', {
      token: adminToken,
      body: {
        rentType: 'LANDLORD_PAYABLE',
        businessType: 'WHOLE',
        housingId: room.housingId,
        roomId: room.roomId,
        counterpartyName: `${TEST_PREFIX} 房东合同`,
        counterpartyPhone: nextPhone(),
        contractStart: '2026-01-01',
        contractEnd: '2026-12-31',
        rentPrice: '2000.00',
        depositMoney: '2000.00',
        paymentMethodCode: 'monthly',
        beforePostpone: 'ADVANCE',
        advanceDay: 5,
      },
    });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const contractId = res.json.data?.id as string;
    const bills = await loadBills(contractId);
    expect(bills).toHaveLength(13);
    const depositBill = bills.find((bill) => bill.billTerm === '押金')!;
    expect(depositBill.tradeDirection).toBe('PAYABLE');
    expect(toMoneyStr(depositBill.receivableAmount)).toBe('2000.00');
    const rentBills = bills.filter((bill) => bill.billTerm !== '押金');
    expect(rentBills.map((bill) => dateOnly(bill.tradeDate)).slice(0, 3)).toEqual([
      '2026-01-01',
      '2026-01-27',
      '2026-02-24',
    ]);
    expect(rentBills.map((bill) => toMoneyStr(bill.receivableAmount)).slice(0, 3)).toEqual([
      '2000.00',
      '2000.00',
      '2000.00',
    ]);
  });

  it('房东详情：押金 2000 单列，第 1 期 stageAmount = 房租净额 2000.00（不回推押金）', async () => {
    seq += 1;
    const res = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `${TEST_PREFIX}-LD-DETAIL-${seq}`,
        doorNumber: `${TEST_PREFIX}-LD-DETAIL-${seq}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: `${TEST_PREFIX} 房东详情${seq}`,
        landlordPhone: nextPhone(),
        hostingStartTime: '2026-01-01',
        hostingEndTime: '2026-12-31',
        joePrice: '2000.00',
        depositMoney: '2000.00',
        paymentMethod: 1,
        advanceType: 'ADVANCE',
        advanceDays: 5,
      },
    });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const housingId = res.json.data?.id as string;
    createdHousingIds.push(housingId);

    const detail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(detail.status, JSON.stringify(detail.json)).toBe(200);
    const stages = detail.json.data.landlordContract.rentStages as Array<{ payCount: number; stageAmount: string }>;
    expect(stages).toHaveLength(12);
    // 第 1 期只有房租净额，不含押金（押金单列）。
    expect(stages[0]?.stageAmount).toBe('2000.00');
    expect(stages[1]?.stageAmount).toBe('2000.00');
    const bills = detail.json.data.landlordContract.bills as Array<{ billTerm: string; receivableAmount: string }>;
    const depositBill = bills.find((bill) => bill.billTerm === '押金');
    expect(depositBill).toBeTruthy();
    expect(depositBill!.receivableAmount).toBe('2000.00');
    const rentBills = bills.filter((bill) => bill.billTerm !== '押金');
    expect(rentBills).toHaveLength(12);
    // 第 1 期房租账单 = 房租净额 2000，押金不并入（押金单列）。
    expect(rentBills[0]?.receivableAmount).toBe('2000.00');
  });

  it('登记房东免租 15 天：分期金额与 generateContractRentStages 一致，账期仍全房通口径', async () => {
    const room = await createRoom('ld-freerent');
    const res = await req('POST', '/api/v1/contracts', {
      token: adminToken,
      body: {
        rentType: 'LANDLORD_PAYABLE',
        businessType: 'WHOLE',
        housingId: room.housingId,
        roomId: room.roomId,
        counterpartyName: `${TEST_PREFIX} 免租房东`,
        counterpartyPhone: nextPhone(),
        contractStart: '2026-01-01',
        contractEnd: '2026-12-31',
        rentPrice: '2000.00',
        depositMoney: '0.00',
        paymentMethodCode: 'monthly',
        beforePostpone: 'ADVANCE',
        advanceDay: 5,
        freeRentDays: 15,
      },
    });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const contractId = res.json.data?.id as string;
    const stages = await loadStages(contractId);
    expect(stages).toHaveLength(12);
    const expected = generateContractRentStages({
      contractStart: '2026-01-01',
      contractEnd: '2026-12-31',
      rentPrice: '2000.00',
      paymentMethodCode: 'monthly',
      freeRentDays: 15,
    });
    expect(stages.map((s) => toMoneyStr(s.stageAmount))).toEqual(expected.map((s) => s.stageAmount));
    // 首期免租 15 天：2000 × (31-15)/31，其余期数全额。
    expect(toMoneyStr(stages[0]!.stageAmount)).toBe('1032.26');
    expect(toMoneyStr(stages[1]!.stageAmount)).toBe('2000.00');
    // 账期仍为全房通链式口径：首期应付日 = 起租日。
    expect(dateOnly(stages[0]!.dueDate)).toBe('2026-01-01');
  });

  // 用原分期的 generatedBillId 定位，不拿（可能提前半个月的）应收日代替账期。
  async function periodBill(contractId: string, start: string) {
    const stage = (await loadStages(contractId)).find((s) => dateOnly(s.startDate) === start);
    expect(stage?.generatedBillId).toMatch(/^[\da-f-]{36}$/);
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.financeBill.findFirstOrThrow({
      where: { id: stage!.generatedBillId!, contractId }, include: { items: { orderBy: { id: 'asc' } } },
    }));
  }

  async function exchangeFixture(overrides: Record<string, unknown> = {}, sourceRoom?: Awaited<ReturnType<typeof createRoom>>) {
    const source = sourceRoom ?? await createRoom('313-原房');
    const target = await createRoom('313-目标');
    const id = await registerTenant(source, { leaseStarttime: '2026-11-01', ...overrides });
    await signContract(id);
    const parent = await req('GET', `/api/v1/contracts/${id}`, { token: adminToken });
    expect(parent.status).toBe(200);
    return {
      id, source, target,
      submit: async (token = adminToken, body: Record<string, unknown> = {}) => {
        const startedAt = Date.now();
        const response = await req('POST', `/api/v1/contracts/${id}/exchange`, {
          token, body: { targetRoomId: target.roomId, exchangeDate: '2026-11-01', newRentPrice: '3600.00',
            paymentMethodCode: 'monthly', newDepositMoney: '3000.00', version: parent.json.data.version, ...body },
        });
        return { ...response, startedAt, finishedAt: Date.now() };
      },
    };
  }

  type ExchangeFixture = Awaited<ReturnType<typeof exchangeFixture>>;
  async function collectRetainedBills(id: string, date: string) {
    for (const b of await loadBills(id)) {
      if (b.debtAmount.gt(0) && (b.billTerm === '押金' || dateOnly(b.billPeriodStart) < date)) {
        await settleBill(b.id, toMoneyStr(b.debtAmount), b.version);
      }
    }
  }

  async function receipts(billId: string) {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.financeFlowAllocation.findMany({
      where: { billId }, include: { flow: true }, orderBy: { id: 'asc' },
    }));
  }

  type LoadedBill = Awaited<ReturnType<typeof loadBills>>[number];
  async function transferredBill(
    original: LoadedBill,
    actual: LoadedBill,
    exchange: Awaited<ReturnType<ExchangeFixture['submit']>>,
    previousRefundContractId: string | null = null,
  ) {
    const source = original.items.find(i => i.level2Code === 'deposit')!;
    expect(source.currentRefundContractId).toBe(previousRefundContractId);
    const receiver: string = exchange.json.data.id;
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.financialAuditLog.findFirstOrThrow({
      where: { entityId: receiver, actionCode: 'CONTRACT_ROOM_EXCHANGED' }, select: { id: true },
    }));
    // 审计在转权之后另行写入；用同进程请求的起止时间核实押金行本身的更新时间。
    const updatedAt = actual.items.find(i => i.id === source.id)!.updatedAt;
    expect(updatedAt.getTime()).toBeGreaterThan(source.updatedAt.getTime());
    expect(updatedAt.getTime()).toBeGreaterThanOrEqual(exchange.startedAt);
    expect(updatedAt.getTime()).toBeLessThanOrEqual(exchange.finishedAt);
    return {
      ...original,
      items: original.items.map(i => i.id === source.id ? { ...i, currentRefundContractId: receiver, updatedAt } : i),
    };
  }

  async function exchangeSnapshot({ source, target }: ExchangeFixture) {
    const roomId = { in: [source.roomId, target.roomId] };
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const contracts = await tx.contractTreaty.findMany({ where: { roomId }, orderBy: { id: 'asc' },
        select: { id: true, contractStatus: true, version: true, checkoutAt: true } });
      const bills = await tx.financeBill.findMany({ where: { roomId }, orderBy: { id: 'asc' }, include: {
        items: { orderBy: { id: 'asc' } }, invoiceRecords: { orderBy: { id: 'asc' } },
        flowAllocations: { include: { flow: true }, orderBy: { id: 'asc' } },
      } });
      const contractIds = { in: contracts.map(c => c.id) };
      return {
        flowCount: await tx.financeFlowRecord.count(),
        approvalCount: await tx.approvalInstance.count(),
        rooms: await tx.room.findMany({ where: { id: roomId }, orderBy: { id: 'asc' },
          select: { id: true, leaseState: true, activeContractId: true, version: true } }),
        contracts,
        bills,
        stages: await tx.contractRentStage.findMany({ where: { contractId: contractIds }, orderBy: { id: 'asc' } }),
        approvals: await tx.approvalInstance.findMany({ where: { bizEntityId: contractIds }, orderBy: { id: 'asc' } }),
        outbox: await tx.domainOutboxEvent.findMany({ where: { aggregateId: { in: [
          ...roomId.in, ...contractIds.in, ...bills.map(b => b.id),
        ] } }, orderBy: { id: 'asc' }, select: { id: true, payload: true } }),
      };
    });
  }

  async function rejectWithoutWrites(fixture: ExchangeFixture, status: number, token = adminToken, body: Record<string, unknown> = {}) {
    const before = await exchangeSnapshot(fixture);
    const response = await fixture.submit(token, body);
    expect(response.status, JSON.stringify(response.json.error)).toBe(status);
    expect(await exchangeSnapshot(fixture)).toEqual(before);
    expect(await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.financialAuditLog.findMany({
      where: { entityType: 'ContractTreaty', actionCode: 'CONTRACT_ROOM_EXCHANGED',
        beforeState: { path: ['oldContractId'], equals: fixture.id } }, select: { id: true },
    }))).toEqual([]);
    return response;
  }

  const mixedDeposit = { otherDeposits: [{ costName: `${TEST_PREFIX}其他押金`, costMethod: 1, costMoney: '80.00' }] };

  const sameDayExchange = { mode: 'RE_SIGN', exchangeDate: '2032-11-01', serviceFee: '0.00' };
  function mixedPeriod(stageAmount = '0.00') {
    const start = sameDayExchange.exchangeDate;
    const end = '2032-11-30';
    return { ...mixedDeposit, leaseStarttime: start, leaseEndtime: end, paymentMethod: -1,
      irregularPayList: [{ payCount: 1, startDate: start, endDate: end, dueDate: start, freeRentDays: 0, stageAmount }] };
  }

  async function zeroRentFixture() {
    const f = await exchangeFixture(mixedPeriod());
    const mixed = await periodBill(f.id, sameDayExchange.exchangeDate);
    const main = (await loadBills(f.id)).find(b => b.billTerm === '押金')!;
    return { f, mixed, main };
  }

  it.each([false, true])('同日真零租，其他押金 80 已核销 %s：普通换房保留原单，只承接主押 3000', async paid => {
    const { f, mixed, main } = await zeroRentFixture();
    const start = sameDayExchange.exchangeDate;
    await settleBill(main.id, '3000.00', main.version);
    const paidMain = (await loadBills(f.id)).find(b => b.id === main.id)!;
    const mainReceipts = await receipts(main.id);
    expect(mainReceipts.map(a => [a.billItemId, toMoneyStr(a.allocatedAmount)])).toEqual([[main.items[0].id, '3000.00']]);
    if (paid) {
      await settleBill(mixed.id, '30.00', mixed.version);
      await settleBill(mixed.id, '50.00', (await periodBill(f.id, start)).version);
    }
    const before = await exchangeSnapshot(f);
    const original = before.bills.find(b => b.id === mixed.id)!;
    const other = original.items.find(i => i.level2Code === 'deposit')!;
    expect(original.items.map(i => [i.level2Code, toMoneyStr(i.amount)]).sort()).toEqual([['deposit', '80.00'], ['rent', '0.00']]);
    expect(original.billStatus).toBe(paid ? 'SETTLED' : 'PENDING');
    expect([original.receivableAmount, original.realAmount, original.debtAmount].map(toMoneyStr))
      .toEqual(paid ? ['80.00', '80.00', '0.00'] : ['80.00', '0.00', '80.00']);
    expect(original.flowAllocations.map(a => [a.billItemId, toMoneyStr(a.allocatedAmount), toMoneyStr(a.flow.tradeAmount)]).sort())
      .toEqual(paid ? [[other.id, '30.00', '30.00'], [other.id, '50.00', '50.00']] : []);
    const result = await f.submit(adminToken, sameDayExchange);
    expect(result.status, JSON.stringify(result.json.error)).toBe(200);
    const childId = result.json.data.id;
    expect((await previewDeposit(childId, '2032-11-30')).depositHeld).toBe('3000.00');
    const after = await exchangeSnapshot(f);
    expect(after.bills.find(b => b.id === mixed.id)).toEqual(original);
    expect(after.flowCount).toBe(before.flowCount);
    expect(await receipts(main.id)).toEqual(mainReceipts);
    const mainAfter = (await loadBills(f.id)).find(b => b.id === main.id)!;
    expect(mainAfter).toEqual(await transferredBill(paidMain, mainAfter, result));
    const childBills = after.bills.filter(b => b.contractId === childId);
    expect(childBills.map(b => [dateOnly(b.billPeriodStart), toMoneyStr(b.debtAmount),
      b.items.map(i => [i.level2Code, toMoneyStr(i.amount)])])).toEqual([[start, '3600.00', [['rent', '3600.00']]]]);
    const audit = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.financialAuditLog.findFirstOrThrow({
      where: { entityId: childId, actionCode: 'CONTRACT_ROOM_EXCHANGED' },
    }));
    expect(audit.beforeState).toMatchObject({ oldContractId: f.id, bills: [] });
    expect(audit.afterState).toMatchObject({ bills: [], exchangeDeposit: { openedAmount: '0.00', openedItemId: null,
      sources: [expect.objectContaining({ billId: main.id, itemId: main.items[0].id, amount: '3000.00' })] } });
  });

  const futureExchange = { ...sameDayExchange, exchangeDate: '2032-10-01', newRentPrice: '3000.00' };

  it.each([true, false])('后期零租混单冻结=%s：只转独立主押，原单不变', async isFrozen => {
    const { f, mixed, main } = await zeroRentFixture();
    await settleBill(main.id, '3000.00', main.version);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.financeBill.update({
      where: { id: mixed.id }, data: { isFrozen },
    }));
    const before = await exchangeSnapshot(f);
    const original = before.bills.find(b => b.id === mixed.id)!;
    const paidMain = (await loadBills(f.id)).find(b => b.id === main.id)!;
    const mainReceipts = await receipts(main.id);
    expect([original.isFrozen, original.billStatus, ...[original.receivableAmount, original.realAmount, original.debtAmount].map(toMoneyStr)])
      .toEqual([isFrozen, 'PENDING', '80.00', '0.00', '80.00']);
    expect(original.items.map(i => [i.level2Code, toMoneyStr(i.amount)]).sort()).toEqual([['deposit', '80.00'], ['rent', '0.00']]);
    if (isFrozen) {
      const originalMode = await rejectWithoutWrites(f, 409, adminToken, { ...futureExchange, mode: 'ORIGINAL_TERMS' });
      expect(originalMode.json.error.message).toBe(`换房涉及原账，请财务复核账单 ${mixed.billCode}`);
    }
    const result = await f.submit(adminToken, futureExchange);
    expect(result.status, JSON.stringify(result.json.error)).toBe(200);
    const childId: string = result.json.data.id;
    const after = await exchangeSnapshot(f);
    expect(after.bills.find(b => b.id === mixed.id)).toEqual(original);
    expect(after.flowCount).toBe(before.flowCount);
    expect(await receipts(main.id)).toEqual(mainReceipts);
    const mainAfter = (await loadBills(f.id)).find(b => b.id === main.id)!;
    expect(mainAfter).toEqual(await transferredBill(paidMain, mainAfter, result));
    expect((await loadBills(childId)).map(b => [dateOnly(b.billPeriodStart), toMoneyStr(b.debtAmount),
      b.items.map(i => [i.level2Code, toMoneyStr(i.amount)])])).toEqual([
      ['2032-10-01', '3000.00', [['rent', '3000.00']]], ['2032-11-01', '3000.00', [['rent', '3000.00']]],
    ]);
    const audit = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.financialAuditLog.findFirstOrThrow({
      where: { entityId: childId, actionCode: 'CONTRACT_ROOM_EXCHANGED' },
    }));
    expect(audit.beforeState).toMatchObject({ oldContractId: f.id, bills: [] });
    expect(audit.afterState).toMatchObject({ bills: [], exchangeDeposit: { openedAmount: '0.00', openedItemId: null,
      sources: [expect.objectContaining({ billId: main.id, itemId: main.items[0].id, amount: '3000.00' })] } });
  });

  it.each([
    { name: '仍欠房租0.01', amount: '99.99', end: '完整' }, { name: '原租已收但租期重叠', amount: '100.00', end: '完整' },
    { name: '旧单缺止日', amount: '100.00', end: '缺失' }, { name: '单头与房租行止日冲突', amount: '100.00', end: '冲突' },
  ])('后期混单：$name，拒办且原账与收款不动', async ({ amount, end }) => {
    const f = await exchangeFixture({ ...mixedPeriod('100.00'), otherDeposits: [],
      otherFees: [{ costName: '物管费', costMethod: 1, costMoney: '80.00' }] });
    const mixed = await periodBill(f.id, sameDayExchange.exchangeDate);
    const main = (await loadBills(f.id)).find(b => b.billTerm === '押金')!;
    await settleBill(main.id, '3000.00', main.version);
    await settleBill(mixed.id, amount, mixed.version);
    const settled = await periodBill(f.id, sameDayExchange.exchangeDate);
    expect([settled.items.find(i => i.level2Code === 'rent')!.realAmount, settled.debtAmount].map(toMoneyStr))
      .toEqual([amount, amount === '100.00' ? '80.00' : '80.01']);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.financeBill.update({ where: { id: mixed.id }, data: {
      isFrozen: true, ...(end === '缺失' ? { billPeriodEnd: null } : end === '冲突' ? { billPeriodEnd: new Date('2032-11-29T00:00:00Z') } : {}),
    } }));
    const response = await rejectWithoutWrites(f, 409, adminToken, futureExchange);
    expect(response.json.error.message).toBe(`换房涉及原账，请财务复核账单 ${mixed.billCode}`);
  });

  type SourceBill = Awaited<ReturnType<typeof periodBill>>;

  function freezeMixed(billId: string) {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.financeBill.update({
      where: { id: billId }, data: { isFrozen: true },
    }));
  }

  async function sourceEvidence(bill: SourceBill, itemId: string, contractId: string, amount: string) {
    const allocations = await receipts(bill.id);
    expect(allocations.map(a => [a.billItemId, toMoneyStr(a.allocatedAmount)])).toEqual([[itemId, amount]]);
    return {
      billId: bill.id, itemId, contractId, amount,
      receipts: allocations.map(a => ({ id: a.id, flowId: a.flowId, amount: toMoneyStr(a.allocatedAmount) })),
    };
  }

  async function recordPriorExchange(input: {
    fixture: ExchangeFixture;
    depositMoney: string;
    sources: Awaited<ReturnType<typeof sourceEvidence>>[];
    opened: { itemId: string; amount: string } | null;
    upstream?: ExchangeFixture;
  }) {
    const { fixture: f, depositMoney, sources, opened, upstream } = input;
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async tx => {
      await tx.contractTreaty.update({ where: { id: f.id }, data: { contractNature: 'ROOM_EXCHANGE', depositMoney } });
      for (const { itemId } of sources) {
        await tx.financeBillItem.update({ where: { id: itemId }, data: { currentRefundContractId: f.id } });
      }
      await tx.financialAuditLog.create({ data: {
        companyId: DEMO_IDS.companyAlpha, entityType: 'ContractTreaty', entityId: f.id, actionCode: 'CONTRACT_ROOM_EXCHANGED',
        ...(upstream ? { beforeState: { oldContractId: upstream.id, oldRoomId: upstream.source.roomId, bills: [] } } : {}),
        afterState: { newContractId: f.id, mode: 'RE_SIGN', exchangeDeposit: {
          version: 1, sources, openedItemId: opened?.itemId ?? null, openedAmount: opened?.amount ?? '0.00',
          contractIds: [...(upstream ? [upstream.id] : []), f.id],
          roomIds: [...(upstream ? [upstream.source.roomId] : []), f.source.roomId],
        } },
      } });
    });
  }

  it.each([false, true])('后期零租混单已有退款权关联=%s：只改变候选押金行归属', async linked => {
    const { f, mixed, main } = await zeroRentFixture();
    const deposit = mixed.items.find(i => i.level2Code === 'deposit')!;
    await settleBill(main.id, '3000.00', main.version);
    const paidMain = (await loadBills(f.id)).find(b => b.id === main.id)!;
    const mainReceipts = await receipts(main.id);
    expect([paidMain.billStatus, toMoneyStr(paidMain.debtAmount), toMoneyStr(paidMain.items[0].realAmount)])
      .toEqual(['SETTLED', '0.00', '3000.00']);
    await freezeMixed(mixed.id);
    if (linked) await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.financeBillItem.update({
      where: { id: deposit.id }, data: { currentRefundContractId: f.id },
    }));
    const before = await exchangeSnapshot(f);
    const oldMixed = before.bills.find(b => b.id === mixed.id)!;
    expect([toMoneyStr(oldMixed.debtAmount), oldMixed.items.find(i => i.id === deposit.id)!.currentRefundContractId])
      .toEqual(['80.00', linked ? f.id : null]);
    if (linked) {
      const denied = await rejectWithoutWrites(f, 409, adminToken, futureExchange);
      expect(denied.json.error.message).toBe('押金无法承接，请转财务复核');
      expect((await loadBills(f.id)).find(b => b.id === main.id)).toEqual(paidMain);
      return;
    }
    const result = await f.submit(adminToken, futureExchange);
    expect(result.status, JSON.stringify(result.json.error)).toBe(200);
    const after = await exchangeSnapshot(f);
    expect(after.bills.find(b => b.id === mixed.id)).toEqual(oldMixed);
    expect(after.flowCount).toBe(before.flowCount);
    expect(await receipts(main.id)).toEqual(mainReceipts);
    const mainAfter = (await loadBills(f.id)).find(b => b.id === main.id)!;
    expect(mainAfter).toEqual(await transferredBill(paidMain, mainAfter, result));
  });

  it.each([true, false])('后期零租混单的第三房历史分摊匹配=%s：原单原行逐笔核对', async matches => {
    const upstream = await zeroRentFixture();
    await settleBill(upstream.main.id, '3000.00', upstream.main.version);
    await settleBill(upstream.mixed.id, '80.00', upstream.mixed.version);
    expect((await loadBills(upstream.f.id)).map(b => [b.billStatus, toMoneyStr(b.debtAmount)]))
      .toEqual([['SETTLED', '0.00'], ['SETTLED', '0.00']]);

    const f = await exchangeFixture({ ...mixedPeriod(), depositMoney: '0.00' });
    const mixed = await periodBill(f.id, sameDayExchange.exchangeDate);
    expect((await loadBills(f.id)).map(b => b.id)).toEqual([mixed.id]);
    await freezeMixed(mixed.id);
    const itemId = upstream.main.items[0].id;
    const evidence = await sourceEvidence(upstream.main, itemId, upstream.f.id, '3000.00');
    await recordPriorExchange({ fixture: f, depositMoney: '3000.00', opened: null, upstream: upstream.f, sources: [{
      ...evidence, receipts: evidence.receipts.map(r => ({ ...r, amount: matches ? r.amount : '2999.99' })),
    }] });
    const originalSource = () => tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.financeBill.findFirstOrThrow({
      where: { id: upstream.main.id, contractId: upstream.f.id, items: { some: { id: itemId } } },
      include: { items: { orderBy: { id: 'asc' } }, invoiceRecords: { orderBy: { id: 'asc' } },
        flowAllocations: { include: { flow: true }, orderBy: { id: 'asc' } } },
    }));
    const from = await originalSource();
    expect(from.roomId).toBe(upstream.f.source.roomId);
    expect(from.items.find(i => i.id === itemId)!.currentRefundContractId).toBe(f.id);
    const before = await exchangeSnapshot(f);
    const candidate = before.bills.find(b => b.id === mixed.id)!;
    expect(toMoneyStr(candidate.debtAmount)).toBe('80.00');
    if (!matches) {
      const denied = await rejectWithoutWrites(f, 409, adminToken, futureExchange);
      expect(denied.json.error.message).toBe('押金无法承接，请转财务复核');
      expect(await originalSource()).toEqual(from);
      return;
    }
    const result = await f.submit(adminToken, futureExchange);
    expect(result.status, JSON.stringify(result.json.error)).toBe(200);
    const after = await exchangeSnapshot(f);
    expect(after.bills.find(b => b.id === mixed.id)).toEqual(candidate);
    expect(after.flowCount).toBe(before.flowCount);
    const actual = await originalSource();
    expect(actual).toEqual(await transferredBill(from, actual, result, f.id));
  });

  it.each([
    { evidenceType: '历史来源', matches: true }, { evidenceType: '历史来源', matches: false },
    { evidenceType: '首期补差', matches: true }, { evidenceType: '首期补差', matches: false },
  ])('保留候选命中$evidenceType，验源匹配=$matches：区分验源和欠款拒办', async ({ evidenceType, matches }) => {
    const f = await exchangeFixture({ ...mixedPeriod(), depositMoney: '0.00' });
    const mixed = await periodBill(f.id, sameDayExchange.exchangeDate);
    expect((await loadBills(f.id)).map(b => b.id)).toEqual([mixed.id]);
    const deposit = mixed.items.find(i => i.level2Code === 'deposit')!;
    await settleBill(mixed.id, '80.00', mixed.version);
    const evidence = await sourceEvidence(mixed, deposit.id, f.id, '80.00');
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async tx => {
      // 已核销押金和实际分摊不动；用另一条待收费用使冻结单仍属于后期混单。
      const subject = await tx.feeSubject.findFirstOrThrow({ where: { companyId: mixed.companyId, groupCode: '57', subjectCode: 'tenant_mgmt' } });
      await tx.financeBillItem.create({ data: {
        companyId: mixed.companyId, billId: mixed.id, billItemCode: `${TEST_PREFIX}-${randomUUID()}`, feeSubjectId: subject.id,
        level1Code: subject.groupCode, level2Code: subject.subjectCode, tradeDirection: 'RECEIVABLE', itemTradeDate: mixed.tradeDate, amount: '80.00',
      } });
      await tx.financeBill.update({ where: { id: mixed.id }, data: {
        isFrozen: true, receivableAmount: '160.00', debtAmount: '80.00', billStatus: 'PARTIAL',
      } });
    });
    const historical = evidenceType === '历史来源';
    await recordPriorExchange({ fixture: f, depositMoney: '80.00',
      sources: historical ? [{ ...evidence, receipts: evidence.receipts.map(r => ({ ...r, amount: matches ? r.amount : '79.99' })) }] : [],
      opened: historical ? null : { itemId: deposit.id, amount: matches ? '80.00' : '79.99' },
    });
    const retained = await periodBill(f.id, sameDayExchange.exchangeDate);
    expect([retained.isFrozen, retained.billStatus, ...[retained.receivableAmount, retained.realAmount, retained.debtAmount].map(toMoneyStr)])
      .toEqual([true, 'PARTIAL', '160.00', '80.00', '80.00']);
    expect(retained.items.find(i => i.id === deposit.id)!.currentRefundContractId).toBe(historical ? f.id : null);

    // 两层守卫对外返回相同的 409；只观察真实服务拒绝时的调用栈，不替换服务或数据库行为。
    const exchange = vi.spyOn(contractService, 'exchangeContract');
    try {
      const denied = await rejectWithoutWrites(f, 409, adminToken, { ...futureExchange, newDepositMoney: '80.00' });
      expect(denied.json.error.message).toBe('押金无法承接，请转财务复核');
      expect(exchange).toHaveBeenCalledTimes(1);
      const failure: unknown = await exchange.mock.results[0]?.value.catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      if (!(failure instanceof Error)) throw new Error('换房服务应抛出复核异常');
      const [guard, caller] = (failure.stack ?? '').split('\n').slice(1, 3);
      expect(guard).toMatch(/\bexchangeReview\b/);
      expect(caller).toMatch(matches ? /\bprepareExchange\b/ : /\bverifySources\b/);
    } finally {
      exchange.mockRestore();
    }
  });

  it.each(['另有上期欠80', '主押缺原收分摊'])('同日零租混单%s：拒办且不转权、不留换房审计', async reason => {
    const { f, mixed, main } = await zeroRentFixture();
    if (reason === '主押缺原收分摊') {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async tx => {
        await tx.financeBill.update({ where: { id: main.id }, data: { realAmount: '3000', debtAmount: '0', billStatus: 'SETTLED' } });
        await tx.financeBillItem.update({ where: { id: main.items[0].id }, data: { realAmount: '3000' } });
      });
    } else {
      await settleBill(main.id, '3000.00', main.version);
      const prior = new Date('2032-10-01T00:00:00Z');
      const rent = mixed.items.find(i => i.level2Code === 'rent')!;
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.financeBill.create({ data: {
        companyId: mixed.companyId, storeId: mixed.storeId, contractId: f.id, ...f.source,
        counterpartyName: `${TEST_PREFIX}上期欠款`, billCode: `${TEST_PREFIX}-${randomUUID()}`, billPeriodStart: prior,
        sourceType: 'CONTRACT_CYCLE', tradeDirection: 'RECEIVABLE', counterpartyType: 'TENANT', tradeDate: prior,
        receivableAmount: '80', debtAmount: '80', billStatus: 'PENDING',
        items: { create: { companyId: mixed.companyId, billItemCode: `${TEST_PREFIX}-${randomUUID()}`, feeSubjectId: rent.feeSubjectId,
          level1Code: '121', level2Code: 'rent', tradeDirection: 'RECEIVABLE', itemTradeDate: prior, periodStart: prior, amount: '80' } },
      } }));
    }
    const response = await rejectWithoutWrites(f, 409, adminToken, sameDayExchange);
    expect(response.json.error.message).toBe('押金无法承接，请转财务复核');
    expect((await loadBills(f.id)).find(b => b.id === main.id)!.items[0].currentRefundContractId).toBeNull();
  });

  it('同日零租混单 80 收后红冲、再收齐：不能只看未红冲流水', async () => {
    const { f, mixed, main } = await zeroRentFixture();
    await settleBill(main.id, '3000.00', main.version);
    await settleBill(mixed.id, '80.00', mixed.version);
    const [payment] = await receipts(mixed.id);
    const reverse = await req('POST', `/api/v1/finance/flows/${payment.flowId}/reverse`, {
      token: adminToken, headers: { 'idempotency-key': `${encodeURIComponent(TEST_PREFIX)}-${randomUUID()}` },
      body: { version: payment.flow.version, reverseReason: `${TEST_PREFIX}冲回其他押金` },
    });
    expect(reverse.status).toBe(200);
    reversalIds.push(reverse.json.data.id);
    await settleBill(mixed.id, '80.00', (await periodBill(f.id, sameDayExchange.exchangeDate)).version);
    const paid = await periodBill(f.id, sameDayExchange.exchangeDate);
    expect([paid.billStatus, ...[paid.receivableAmount, paid.realAmount, paid.debtAmount].map(toMoneyStr)])
      .toEqual(['SETTLED', '80.00', '80.00', '0.00']);
    expect((await receipts(mixed.id)).map(a => [a.flow.isReversed, toMoneyStr(a.allocatedAmount)]).sort())
      .toEqual([[false, '80.00'], [true, '80.00']]);
    expect((await rejectWithoutWrites(f, 409, adminToken, sameDayExchange)).json.error.message)
      .toBe(`换房涉及原账，请财务复核账单 ${mixed.billCode}`);
  });

  it.each(['冻结', '有效发票', '明细不符'])('同日零租混单%s：保留原账，转财务复核', async reason => {
    const { f, mixed, main } = await zeroRentFixture();
    await settleBill(main.id, '3000.00', main.version);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async tx => {
      if (reason === '冻结') await tx.financeBill.update({ where: { id: mixed.id }, data: { isFrozen: true } });
      if (reason === '有效发票') await tx.invoiceRecord.create({ data: { companyId: mixed.companyId, billId: mixed.id,
        invoiceType: '电子普通发票', invoiceAmount: '80', buyerTitle: `${TEST_PREFIX}发票`, buyerTaxNo: `${TEST_PREFIX}323`, invoiceStatus: 'ISSUED' } });
      if (reason === '明细不符') await tx.financeBillItem.update({ where: { id: mixed.items.find(i => i.level2Code === 'deposit')!.id },
        data: { amount: '79' } });
    });
    expect((await rejectWithoutWrites(f, 409, adminToken, sameDayExchange)).json.error.message)
      .toBe(`换房涉及原账，请财务复核账单 ${mixed.billCode}`);
  });

  it.each([false, true])('合同及两房同店、同日零租混单跨店，80 已核销 %s：404 不含原单号', async paid => {
    const { f, mixed, main } = await zeroRentFixture();
    await settleBill(main.id, '3000.00', main.version);
    if (paid) await settleBill(mixed.id, '80.00', mixed.version);
    const token = await createStaff({ roleCode: `${TEST_PREFIX}-${randomUUID().slice(0, 8)}`,
      roleName: `${TEST_PREFIX}换房经办`, rentVisible: true, depositVisible: true,
      authCodes: ['contract:treaty:view', 'contract:treaty:checkout', 'finance:bill:view'] });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.financeBill.update({
      where: { id: mixed.id }, data: { storeId: DEMO_IDS.storeXuhui },
    }));
    const response = await rejectWithoutWrites(f, 404, token, sameDayExchange);
    expect(JSON.stringify(response.json.error)).not.toContain(mixed.billCode);
  });

  it('同日房租 3000 被定金全抵：原账复核，不恢复已用定金', async () => {
    const source = await createRoom('323-定金全抵');
    const start = sameDayExchange.exchangeDate;
    const phone = nextPhone();
    const deposit = await req('POST', `/api/v1/rooms/${source.roomId}/deposit`, { token: adminToken,
      body: { counterpartyName: `${TEST_PREFIX}定金客`, counterpartyPhone: phone, depositAmount: '3000.00', expectedMoveInDate: start } });
    expect(deposit.status).toBe(200);
    if (deposit.json.data.approvalId) createdApprovalIds.push(deposit.json.data.approvalId);
    const f = await exchangeFixture({ ...mixedPeriod('3000.00'), name: `${TEST_PREFIX}定金客`, phone, applyEarnestDeduction: true }, source);
    await collectRetainedBills(f.id, start);
    const used = () => tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => getEarnestUsedAmountInTx(tx, source.roomId, deposit.json.data.billId));
    const mixed = await periodBill(f.id, start);
    const rent = mixed.items.find(i => i.level2Code === 'rent')!;
    expect([rent.amount, rent.earnestMoney, mixed.debtAmount, await used()].map(toMoneyStr)).toEqual(['0.00', '3000.00', '80.00', '3000.00']);
    expect((await rejectWithoutWrites(f, 409, adminToken, sameDayExchange)).json.error.message)
      .toBe(`换房涉及原账，请财务复核账单 ${mixed.billCode}`);
    expect(toMoneyStr(await used())).toBe('3000.00');
  });

  it('同日房租 3000 已正常核销、另欠杂费 80：拒办，保留原收分摊', async () => {
    const f = await exchangeFixture({ ...mixedPeriod('3000.00'), otherDeposits: [],
      otherFees: [{ costName: '物管费', costMethod: 1, costMoney: '80.00' }] });
    const start = sameDayExchange.exchangeDate;
    await collectRetainedBills(f.id, start);
    const mixed = await periodBill(f.id, start);
    await settleBill(mixed.id, '3000.00', mixed.version);
    const paid = await periodBill(f.id, start);
    const rent = paid.items.find(i => i.level2Code === 'rent')!;
    expect([rent.realAmount, paid.debtAmount].map(toMoneyStr)).toEqual(['3000.00', '80.00']);
    expect((await receipts(mixed.id)).map(a => [a.billItemId, toMoneyStr(a.allocatedAmount)])).toEqual([[rent.id, '3000.00']]);
    expect((await rejectWithoutWrites(f, 409, adminToken, sameDayExchange)).json.error.message)
      .toBe(`换房涉及原账，请财务复核账单 ${mixed.billCode}`);
  });

  it.each(['未收', '仅收1200', '部分收后降至1200', '主押改价', '主押改回', '作废主押', '降押', '降到零', '以前账期欠租', '历史缺证', '标收无分摊', '原收冲后重收'] as const)(
    '普通重签前核来源：%s 409 且合同、两房、单行、分摊与审批不变', async reason => {
      const f = await exchangeFixture({ leaseStarttime: reason === '以前账期欠租' ? '2026-10-01' : '2026-11-01' });
      let bill = (await loadBills(f.id)).find(b => b.billTerm === '押金')!;
      if (reason === '作废主押' || reason === '主押改价' || reason === '主押改回') await withPricePolicy(false, async () => {
        const remove = reason === '作废主押';
        const res = await req(remove ? 'DELETE' : 'PATCH', `/api/v1/finance/bills/${bill.id}`, { token: adminToken,
          body: { version: bill.version, ...(remove ? { reason: `${TEST_PREFIX}作废` } : { receivableAmount: '2900.00' }) } });
        expect(res.status).toBe(200);
        if (reason === '主押改回') {
          const restored = await req('PATCH', `/api/v1/finance/bills/${bill.id}`, { token: adminToken,
            body: { version: res.json.data.version, receivableAmount: '3000.00' } });
          expect(restored.status).toBe(200);
        }
      }, reason === '作废主押' ? { directDeleteFinance: true } : {});
      if (reason === '标收无分摊') {
        await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async tx => {
          await tx.financeBill.update({ where: { id: bill.id }, data: { realAmount: '3000', debtAmount: '0', billStatus: 'SETTLED' } });
          await tx.financeBillItem.update({ where: { id: bill.items[0].id }, data: { realAmount: '3000' } });
        });
      } else if (!['未收', '作废主押'].includes(reason)) {
        bill = (await loadBills(f.id)).find(b => b.id === bill.id)!;
        await settleBill(bill.id, reason === '仅收1200' || reason === '部分收后降至1200' ? '1200.00' : toMoneyStr(bill.debtAmount), bill.version);
      }
      if (reason === '历史缺证') await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.contractTreaty.update({
        where: { id: f.id }, data: { contractNature: 'ROOM_EXCHANGE' },
      }));
      if (reason === '部分收后降至1200') await withPricePolicy(false, async () => {
        const partial = (await loadBills(f.id)).find(b => b.id === bill.id)!;
        expect((await req('PATCH', `/api/v1/finance/bills/${bill.id}`, { token: adminToken,
          body: { version: partial.version, receivableAmount: '1200.00' } })).status).toBe(200);
      });
      if (reason === '原收冲后重收') {
        const [a] = await receipts(bill.id);
        const res = await req('POST', `/api/v1/finance/flows/${a.flowId}/reverse`, {
          token: adminToken, headers: { 'idempotency-key': `321-${randomUUID()}` },
          body: { version: a.flow.version, reverseReason: `${TEST_PREFIX}冲正` } });
        expect(res.status).toBe(200);
        reversalIds.push(res.json.data.id);
        const reopened = (await loadBills(f.id)).find(b => b.id === bill.id)!;
        await settleBill(bill.id, '3000.00', reopened.version);
      }
      const before = await exchangeSnapshot(f);
      const refused = await f.submit(adminToken, { newDepositMoney: reason === '降押' ? '2000.00' : reason === '降到零' ? '0.00' : '3000.00' });
      expect(refused.status).toBe(409);
      expect(refused.json.error).toMatchObject({ code: 'CONFLICT', message: '押金无法承接，请转财务复核' });
      expect(await exchangeSnapshot(f)).toEqual(before);
      if (reason === '仅收1200') {
        await collectRetainedBills(f.id, '2026-11-01');
        const accepted = await f.submit();
        expect(accepted.status).toBe(200);
        expect((await previewDeposit(accepted.json.data.id)).depositHeld).toBe('3000.00');
        const after = await exchangeSnapshot(f);
        expect((await f.submit()).status).toBe(409);
        expect(await exchangeSnapshot(f)).toEqual(after);
      }
    });

  it('已有待处理退房时，未缴押金不覆盖原换房状态错误', async () => {
    const f = await exchangeFixture();
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.contractTreaty.update({
      where: { id: f.id }, data: { contractStatus: 'CHECKING_OUT' },
    }));
    const denied = await rejectWithoutWrites(f, 409);
    expect(denied.json.error).toMatchObject({ code: 'STATE_TRANSITION_INVALID', message: '合同当前状态不允许办理换房' });
  });

  async function previewDeposit(id: string, date = '2026-12-31') {
    const res = await req('GET', `/api/v1/contracts/${id}/checkout-preview?actualCheckoutDate=${date}`, { token: adminToken });
    expect(res.status, JSON.stringify(res.json.error)).toBe(200);
    return res.json.data;
  }

  it('旧房快速支押金 1000：未付、部分付、已付、冲正均拒办且不改原账', async () => {
    const f = await exchangeFixture();
    await collectRetainedBills(f.id, '2026-11-01');
    const subject = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.feeSubject.findFirstOrThrow({
      where: { groupCode: '121', subjectCode: 'deposit' },
    }));
    const expense = await req('POST', `/api/v1/rooms/${f.source.roomId}/quick-accounting`, { token: adminToken, body: {
      businessType: 'WHOLE', storeId: DEMO_IDS.storePudong, counterpartyType: 'TENANT', counterpartyName: `${TEST_PREFIX}退款`,
      tradeDate: '2026-11-01', settled: false, rows: [{ direction: 'PAYABLE', feeSubjectId: subject.id,
        receivableAmount: '1000.00', realAmount: '0.00' }], generateFlow: false,
    } });
    expect(expense.status).toBe(201);
    const [id] = expense.json.data.billIds;
    for (const [action, paid, debt] of [
      ['查', '0.00', '1000.00'], ['400.00', '400.00', '600.00'], ['600.00', '1000.00', '0.00'], ['冲', '400.00', '600.00'],
    ]) {
      const get = () => tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.financeBill.findUniqueOrThrow({ where: { id } }));
      if (action === '冲') {
        const last = (await receipts(id)).find(a => a.allocatedAmount.eq(600))!;
        const reverse = await req('POST', `/api/v1/finance/flows/${last.flowId}/reverse`, { token: adminToken,
          headers: { 'idempotency-key': `321-${randomUUID()}` }, body: { reverseReason: `${TEST_PREFIX}冲回`, version: last.flow.version } });
        expect(reverse.status).toBe(200);
        reversalIds.push(reverse.json.data.id);
      } else if (action !== '查') await settleBill(id, action, (await get()).version);
      const b = await get();
      expect([toMoneyStr(b.realAmount), toMoneyStr(b.debtAmount)]).toEqual([paid, debt]);
      expect((await rejectWithoutWrites(f, 409)).json.error.message).toBe('押金无法承接，请转财务复核');
    }
  });

  it('承接后：原收款禁冲，补差首单不可作废或调整押金，单、行、流水均不变', async () => {
    const f = await exchangeFixture();
    await collectRetainedBills(f.id, '2026-11-01');
    const exchange = await f.submit(adminToken, { newDepositMoney: '3500.00' });
    expect(exchange.status).toBe(200);
    const bill = await periodBill(exchange.json.data.id, '2026-11-01');
    const deposit = bill.items.find(i => i.level2Code === 'deposit')!;
    // PR#330 调首个费用项。明确本夹具的开单顺序，使拟改行确实是补差押金。
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.financeBillItem.update({
      where: { id: deposit.id }, data: { createdAt: new Date(bill.createdAt.getTime() - 1) },
    }));
    const before = await exchangeSnapshot(f);
    const [a] = await receipts(before.bills.find(b => b.contractId === f.id && b.billTerm === '押金')!.id);
    const reverse = await req('POST', `/api/v1/finance/flows/${a.flowId}/reverse`, { token: adminToken,
      headers: { 'idempotency-key': `321-${randomUUID()}` }, body: { reverseReason: `${TEST_PREFIX}冲回`, version: a.flow.version } });
    expect(reverse.status).toBe(409);
    await withPricePolicy(false, async () => {
      const url = `/api/v1/finance/bills/${bill.id}`;
      expect((await req('PATCH', url, { token: adminToken, body: { version: bill.version,
        receivableAmount: toMoneyStr(bill.receivableAmount.minus(100)) } })).status).toBe(409);
      expect((await req('DELETE', url, { token: adminToken, body: { version: bill.version, reason: `${TEST_PREFIX}作废` } })).status).toBe(409);
    }, { directDeleteFinance: true });
    expect(await exchangeSnapshot(f)).toEqual(before);
  });

  it.each([
    ['0.00', '200.00', '200.00', false], ['0.00', '200.00', '200.00', true],
    ['3000.00', '3000.00', '0.00', false], ['3000.00', '3500.00', '500.00', false], ['3000.00', '3500.00', '500.00', true],
  ] as const)('两跳 %s→%s：首单押差 %s，单改房租 %s，原流不动且仅末约领款', async (aDeposit, bDeposit, opened, editRent) => {
    const a = await exchangeFixture({ depositMoney: aDeposit });
    await collectRetainedBills(a.id, '2026-11-01');
    const first = await a.submit(adminToken, { newDepositMoney: bDeposit, newRentPrice: bDeposit === '3500.00' && !editRent ? '0.00' : '3600.00',
      ...(aDeposit === '0.00' ? { serviceFee: '50.00' } : {}) });
    expect(first.status).toBe(200);
    const b = first.json.data;
    const room = await createRoom('321-第三间');
    const next = () => req('POST', `/api/v1/contracts/${b.id}/exchange`, { token: adminToken, body: {
      version: b.version, targetRoomId: room.roomId, exchangeDate: '2026-11-16',
      newRentPrice: '0.00', paymentMethodCode: 'monthly', newDepositMoney: bDeposit,
    } });
    const bill = await periodBill(b.id, '2026-11-01');
    // 先改价再转权（首次开押），以及先承接再改价（升押混单），均只动房租。
    if (aDeposit === '0.00') {
      expect([bill.receivableAmount, bill.debtAmount].map(toMoneyStr)).toEqual(['3850.00', '3850.00']);
      expect(bill.items.map(i => [i.level2Code, toMoneyStr(i.amount)]).sort())
        .toEqual([['deposit', '200.00'], ['rent', '3600.00'], ['tenant_service', '50.00']]);
    }
    if (editRent) await withPricePolicy(false, async () => {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.financeBillItem.update({
        where: { id: bill.items.find(i => i.level2Code === 'rent')!.id }, data: { createdAt: new Date(bill.createdAt.getTime() - 1) },
      }));
      const amount = toMoneyStr(bill.receivableAmount.minus(100));
      const edit = await req('PATCH', `/api/v1/finance/bills/${bill.id}`, { token: adminToken,
        body: { version: bill.version, receivableAmount: amount } });
      expect(edit.status).toBe(200);
      const changed = await periodBill(b.id, '2026-11-01');
      expect(changed.items.filter(i => i.level2Code === 'deposit')).toEqual(bill.items.filter(i => i.level2Code === 'deposit'));
      expect(toMoneyStr(changed.items.find(i => i.level2Code === 'rent')!.amount)).toBe('3500.00');
    });
    const added = bill.items.filter(i => i.level2Code === 'deposit');
    if (aDeposit === bDeposit) expect(added).toEqual([]);
    else {
      expect(added.map(i => toMoneyStr(i.amount))).toEqual([opened]);
      expect(added[0].currentRefundContractId).toBeNull();
    }
    if (bDeposit === '3500.00') {
      await settleBill(bill.id, '200.00', (await periodBill(b.id, '2026-11-01')).version);
      const partial = await periodBill(b.id, '2026-11-01');
      expect(toMoneyStr(partial.items.find(i => i.id === added[0].id)!.realAmount)).toBe('200.00');
      if (!editRent) expect(toMoneyStr(partial.debtAmount)).toBe('300.00');
      const denied = await next();
      expect(denied.status).toBe(409);
      expect(denied.json.error.message).toBe('押金无法承接，请转财务复核');
      expect(await periodBill(b.id, '2026-11-01')).toEqual(partial);
    }
    await collectRetainedBills(b.id, '2026-11-16');
    const payments = await receipts(bill.id);
    const second = await next();
    expect(second.status, JSON.stringify(second.json.error)).toBe(200);
    const c = second.json.data;
    expect((await loadBills(c.id)).flatMap(row => row.items.filter(i => i.level2Code === 'deposit'))).toEqual([]);
    const previews = await Promise.all([a.id, b.id, c.id].map(id => previewDeposit(id)));
    expect(previews.map(p => p.depositHeld)).toEqual(['0.00', '0.00', bDeposit]);
    if (added.length) {
      const log = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.financialAuditLog.findFirstOrThrow({
        where: { entityId: b.id, actionCode: 'CONTRACT_ROOM_EXCHANGED' },
      }));
      expect(log.afterState).toMatchObject({ exchangeDeposit: { openedItemId: added[0].id } });
    }
    const checkout = await req('POST', `/api/v1/contracts/${c.id}/checkout?previewBillLineKeys=${previews[2].previewBillLineKeys}`,
      { token: adminToken, body: { checkoutTypeCode: 'normal_expire', actualCheckoutDate: '2026-12-31', version: c.version } });
    expect(checkout.status).toBe(200);
    const confirmations = (await loadBills(c.id)).filter(row => row.sourceType === 'CHECKOUT_SETTLEMENT');
    expect(confirmations.map(row => [row.tradeDirection, toMoneyStr(row.debtAmount)])).toEqual([['PAYABLE', bDeposit]]);
    await settleBill(confirmations[0].id, bDeposit, confirmations[0].version);
    expect((await receipts(confirmations[0].id)).map(a => toMoneyStr(a.flow.tradeAmount))).toEqual([bDeposit]);
    expect((await previewDeposit(c.id)).depositHeld).toBe('0.00');
    expect(await receipts(bill.id)).toEqual(payments);
  });

  it('承接合同续约和实际转租都不关约，不转移押金', async () => {
    const f = await exchangeFixture();
    await collectRetainedBills(f.id, '2026-11-01');
    const b = await f.submit();
    expect(b.status).toBe(200);
    const { id, version } = b.json.data;
    const before = await exchangeSnapshot(f);
    for (const [action, body] of [
      ['renew', { newContractEnd: '2027-12-31', newRentPrice: '3600.00', paymentMethodCode: 'monthly', version }],
      ['sublease', { subleaseDate: '2026-11-16', newTenantName: `${TEST_PREFIX}新租客`, newTenantPhone: nextPhone(), version }],
    ] as const) {
      const result = await req('POST', `/api/v1/contracts/${id}/${action}`, { token: adminToken, body });
      expect(result.status).toBe(409);
      expect(await exchangeSnapshot(f)).toEqual(before);
      expect((await previewDeposit(id)).depositHeld).toBe('3000.00');
    }
  });

  async function withPricePolicy(noUpdateMoney: boolean, run: () => Promise<void>, deletePolicy: { directDeleteFinance?: true } = {}) {
    const companyId = DEMO_IDS.companyAlpha;
    const config = await tenantPrisma.withTenant(companyId, (tx) => tx.businessRuleConfig.create({
      data: { companyId, scopeType: 'COMPANY', scopeId: companyId, ruleDomain: 'FINANCE_POLICY',
        ruleKey: `${TEST_PREFIX}-313-${randomUUID()}`, rulePayload: { noUpdateMoney, ...deletePolicy } },
    }));
    try {
      await run();
    } finally {
      await tenantPrisma.withTenant(companyId, (tx) => tx.businessRuleConfig.delete({ where: { id: config.id } }));
    }
  }

  it('换房权可办纯租；原混单缺改价权拒办，仅补该权后押金仍按原行核销', async () => {
    const authCodes = ['contract:treaty:view', 'contract:treaty:checkout', 'finance:bill:view'];
    const roleCode = `${TEST_PREFIX}-313-${randomUUID().slice(0, 8)}`;
    const staff = await createStaff({ roleCode, roleName: `${TEST_PREFIX} 换房经办`, rentVisible: true, depositVisible: true, authCodes });
    const mixed = await exchangeFixture(mixedDeposit);
    await collectRetainedBills(mixed.id, '2026-11-01');
    const original = await periodBill(mixed.id, '2026-11-01');
    expect([original.billStatus, toMoneyStr(original.receivableAmount), toMoneyStr(original.debtAmount)])
      .toEqual(['PENDING', '3080.00', '3080.00']);
    const visible = await req('GET', `/api/v1/finance/bills/${original.id}`, { token: staff });
    expect(visible.status).toBe(200);
    expect(visible.json.data.receivableAmount).toBe('3080.00');
    const deposit = original.items.find((item) => item.level2Code === 'deposit')!;
    const rent = original.items.find((item) => item.level2Code === 'rent')!;
    await withPricePolicy(false, async () => {
      await rejectWithoutWrites(mixed, 403, staff);
      const pure = await exchangeFixture();
      await collectRetainedBills(pure.id, '2026-11-01');
      expect((await pure.submit(staff)).status).toBe(200);
      expect((await periodBill(pure.id, '2026-11-01')).billStatus).toBe('CANCELLED');

      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        const position = await tx.positionRole.findFirstOrThrow({ where: { roleCode } });
        const permission = await tx.platformPermissionCatalog.findUniqueOrThrow({ where: { authCode: 'finance:bill:create' } });
        await tx.positionPermission.create({ data: { companyId: DEMO_IDS.companyAlpha,
          positionId: position.id, permissionId: permission.id, authCode: permission.authCode } });
      });
      expect((await mixed.submit(staff)).status).toBe(200);
      const updated = await periodBill(mixed.id, '2026-11-01');
      expect([updated.id, updated.billStatus, updated.version, toMoneyStr(updated.receivableAmount), toMoneyStr(updated.debtAmount)])
        .toEqual([original.id, 'PENDING', original.version + 1, '80.00', '80.00']);
      expect(updated.items.map((i) => [i.id, toMoneyStr(i.amount)]).sort()).toEqual([[rent.id, '0.00'], [deposit.id, '80.00']].sort());
      await settleBill(updated.id, '80.00', updated.version);
      const allocations = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.financeFlowAllocation.findMany({ where: { billId: original.id } }));
      expect(allocations.map((a) => [a.billItemId, toMoneyStr(a.allocatedAmount)])).toEqual([[deposit.id, '80.00']]);
      expect(toMoneyStr((await periodBill(mixed.id, '2026-11-01')).debtAmount)).toBe('0.00');
    });
  });

  it('普通重签只承接独立单实收的主押金 3000，同日混单的其他押金 80 留原行核销', async () => {
    const f = await exchangeFixture(mixedDeposit);
    const main = (await loadBills(f.id)).find(b => b.billTerm === '押金')!;
    await settleBill(main.id, '3000.00', main.version);
    const paid = (await loadBills(f.id)).find(b => b.id === main.id)!;
    const allocations = await receipts(main.id);
    expect(paid.billStatus).toBe('SETTLED');
    expect([paid.receivableAmount, paid.realAmount, paid.debtAmount].map(toMoneyStr)).toEqual(['3000.00', '3000.00', '0.00']);
    expect(allocations.map(a => [a.billItemId, toMoneyStr(a.allocatedAmount)])).toEqual([[paid.items[0].id, '3000.00']]);

    const mixed = await periodBill(f.id, '2026-11-01');
    const rent = mixed.items.find(i => i.level2Code === 'rent')!;
    const other = mixed.items.find(i => i.level2Code === 'deposit')!;
    expect([rent.amount, other.amount, mixed.debtAmount].map(toMoneyStr)).toEqual(['3000.00', '80.00', '3080.00']);
    const staff = await createStaff({ roleCode: `${TEST_PREFIX}-321-${randomUUID().slice(0, 8)}`, roleName: `${TEST_PREFIX} 改价经办`,
      rentVisible: true, depositVisible: true,
      authCodes: ['contract:treaty:view', 'contract:treaty:checkout', 'finance:bill:view', 'finance:bill:create'] });
    await withPricePolicy(false, async () => {
      const exchange = await f.submit(staff, { mode: 'RE_SIGN', newDepositMoney: '3000.00' });
      expect(exchange.status, JSON.stringify(exchange.json.error)).toBe(200);
      const childId = exchange.json.data.id;
      expect((await previewDeposit(f.id)).depositHeld).toBe('0.00');
      expect((await previewDeposit(childId)).depositHeld).toBe('3000.00');
      expect((await loadBills(childId)).flatMap(b => b.items.filter(i => i.level2Code === 'deposit'))).toEqual([]);

      const retained = await periodBill(f.id, '2026-11-01');
      expect([retained.id, retained.billStatus, toMoneyStr(retained.receivableAmount), toMoneyStr(retained.debtAmount)])
        .toEqual([mixed.id, 'PENDING', '80.00', '80.00']);
      expect(retained.items.map(i => [i.id, toMoneyStr(i.amount), i.currentRefundContractId]).sort())
        .toEqual([[rent.id, '0.00', null], [other.id, '80.00', null]].sort());
      await settleBill(retained.id, '80.00', retained.version);
      expect((await receipts(mixed.id)).map(a => [a.billItemId, toMoneyStr(a.allocatedAmount)])).toEqual([[other.id, '80.00']]);
      expect(toMoneyStr((await periodBill(f.id, '2026-11-01')).debtAmount)).toBe('0.00');
      expect((await previewDeposit(childId)).depositHeld).toBe('3000.00');
      const mainAfter = (await loadBills(f.id)).find(b => b.id === main.id)!;
      expect(mainAfter).toEqual(await transferredBill(paid, mainAfter, exchange));
      expect(await receipts(main.id)).toEqual(allocations);
    });
  });

  it.each(['范围外', '金额不可见', '审核超时', '禁止改价', '有抵扣', 'APPLIED', 'ISSUING', 'ISSUED'] as const)(
    '同日混单：%s 保留原账、票据、两房及合同版本', async (reason) => {
      const f = await exchangeFixture(mixedDeposit);
      const bill = await periodBill(f.id, '2026-11-01');
      const staff = await createStaff({ roleCode: `${TEST_PREFIX}-313-${randomUUID().slice(0, 8)}`, roleName: `${TEST_PREFIX} 改价经办`,
        rentVisible: true, depositVisible: reason !== '金额不可见',
        authCodes: ['contract:treaty:checkout', 'contract:treaty:view', 'finance:bill:create'] });
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        if (reason === '范围外') await tx.financeBill.update({ where: { id: bill.id }, data: { storeId: DEMO_IDS.storeXuhui } });
        if (reason === '审核超时') await tx.contractTreaty.update({ where: { id: f.id }, data: {
          contractStatus: 'PENDING_AFTER_AUDIT', afterAuditStatus: 'PENDING', signedAt: new Date(Date.now() - 31 * 86400000),
        } });
        if (reason === '有抵扣') {
          const rent = bill.items.find((i) => i.level2Code === 'rent')!;
          await tx.financeBillItem.update({ where: { id: rent.id }, data: { couponMoney: '20.00', amount: '2980.00' } });
          await tx.financeBill.update({ where: { id: bill.id }, data: { receivableAmount: '3060.00', debtAmount: '3060.00' } });
        }
        if (reason === 'APPLIED' || reason === 'ISSUING' || reason === 'ISSUED') await tx.invoiceRecord.create({ data: {
          companyId: DEMO_IDS.companyAlpha, billId: bill.id, invoiceType: '电子普通发票', invoiceAmount: '3080.00',
          buyerTitle: `${TEST_PREFIX} 发票`, buyerTaxNo: `${TEST_PREFIX}313`, invoiceStatus: reason,
        } });
      });
      await withPricePolicy(reason === '禁止改价', async () => {
        const response = await rejectWithoutWrites(f, reason === '范围外' ? 404 : reason === '金额不可见' ? 403 : 409, staff);
        if (reason === '范围外') expect(JSON.stringify(response.json.error)).not.toContain(bill.billCode);
        if (reason === '审核超时') expect(response.json.error.message).toContain('租后审核超时');
        if (reason === '金额不可见') expect(response.json.error.message).toBe('无权修改该账单金额');
        if (reason === '禁止改价') expect(response.json.error.message).toContain('禁止修改应收金额');
      });
    },
  );

  it.each([
    ['2026-11-01', '900.00'], ['2026-11-01', '3000.00'], ['2026-12-01', '3000.00'],
  ])('期首换房，旧 %s 实际已核销 %s：拒办并保留流水及分摊', async (period, amount) => {
    const f = await exchangeFixture();
    const bill = await periodBill(f.id, period);
    await settleBill(bill.id, amount, bill.version);
    const paid = await periodBill(f.id, period);
    expect([paid.billStatus, toMoneyStr(paid.realAmount), toMoneyStr(paid.debtAmount)])
      .toEqual(amount === '900.00' ? ['PARTIAL', amount, '2100.00'] : ['SETTLED', amount, '0.00']);
    await rejectWithoutWrites(f, 409);
    if (period === '2026-12-01') {
      await collectRetainedBills(f.id, '2026-11-16');
      const before = (await exchangeSnapshot(f)).bills.find((b) => b.id === bill.id);
      expect((await f.submit(adminToken, { exchangeDate: '2026-11-16' })).status).toBe(200);
      expect((await exchangeSnapshot(f)).bills.find((b) => b.id === bill.id)).toEqual(before);
    }
  });

  it.each([
    ['2026-11-16', ['3600.00', '1920.00']],
    ['2026-11-30', ['3600.00', '240.00']],
    ['2026-12-01', ['3600.00']],
  ] as const)('边界 %s：期中、末日沿用现状，次期首日不重收', async (date, amounts) => {
    const f = await exchangeFixture();
    await collectRetainedBills(f.id, date);
    const november = await periodBill(f.id, '2026-11-01');
    const res = await f.submit(adminToken, { exchangeDate: date });
    expect(res.status).toBe(200);
    expect(await periodBill(f.id, '2026-11-01')).toEqual(november);
    const oldDecember = await periodBill(f.id, '2026-12-01');
    expect(oldDecember.billStatus).toBe('CANCELLED');
    if (date === '2026-12-01') expect(toMoneyStr(oldDecember.debtAmount)).toBe('0.00');
    expect((await loadBills(res.json.data.id)).map((b) => toMoneyStr(b.receivableAmount))).toEqual(amounts);
  });

  it('12 月旧租直抵现金券 20 元后，11/16、11/30 换房均拒办，保留审批与待收 2980', async () => {
    const f = await exchangeFixture();
    const bill = await periodBill(f.id, '2026-12-01');
    const grant = await req('POST', `/api/v1/rooms/${f.source.roomId}/coupons`, {
      token: adminToken, body: { billId: bill.id, couponName: `${TEST_PREFIX}换房直抵券`, couponType: 'CASH', amount: '20.00' },
    });
    expect(grant.status).toBe(200);
    const approvalId: string = grant.json.data.approvalId;
    createdApprovalIds.push(approvalId);
    const approvalUrl = `/api/v1/approvals/${approvalId}`;
    const approved = await req('POST', `${approvalUrl}/decision`, {
      token: adminToken, body: { version: 1, decision: 'APPROVE' },
    });
    expect(approved.status).toBe(200);
    expect(approved.json.data).toMatchObject({ auditStatus: 'APPROVED', bizEntityId: bill.id });
    const net = await periodBill(f.id, '2026-12-01');
    expect([net.billStatus, toMoneyStr(net.receivableAmount), toMoneyStr(net.realAmount), toMoneyStr(net.debtAmount)])
      .toEqual(['PENDING', '2980.00', '0.00', '2980.00']);
    expect(net.items.map((i) => [i.level2Code, toMoneyStr(i.couponMoney)])).toEqual([['rent', '20.00']]);

    const before = await exchangeSnapshot(f);
    for (const exchangeDate of ['2026-11-16', '2026-11-30']) {
      const result = await f.submit(adminToken, { exchangeDate });
      expect(result.status).toBe(409);
      expect(result.json.error).toMatchObject({ code: 'CONFLICT', message: expect.stringContaining(`请财务复核账单 ${bill.billCode}`) });
      expect(await exchangeSnapshot(f)).toEqual(before);
      const approval = await req('GET', approvalUrl, { token: adminToken });
      expect(approval.status).toBe(200);
      expect(approval.json.data).toEqual(approved.json.data);
    }
  });

  it('未出旧单的分期首日仅出新租，不补造旧单', async () => {
    const f = await exchangeFixture({ leaseStarttime: '2026-10-01', generateAllStageBills: false });
    await collectRetainedBills(f.id, '2026-11-01');
    const before = await loadBills(f.id);
    const deposit = before.find(b => b.billTerm === '押金')!;
    const paid = await receipts(deposit.id);
    expect((await loadStages(f.id)).slice(1).map((s) => s.generatedBillId)).toEqual([null, null]);
    const res = await f.submit();
    expect(res.status).toBe(200);
    const after = await loadBills(f.id);
    const transferred = await transferredBill(deposit, after.find(b => b.id === deposit.id)!, res);
    expect(after).toEqual(before.map(b => b.id === deposit.id ? transferred : b));
    expect(await receipts(deposit.id)).toEqual(paid);
    expect((await loadBills(res.json.data.id)).map((b) => toMoneyStr(b.receivableAmount))).toEqual(['3600.00', '3600.00']);
  });

  it.each([false, true])('逐单核汇总和租金，新首单有押差及服务费：%s', async (extras) => {
    const f = await exchangeFixture({ leaseStarttime: '2026-10-01' });
    await collectRetainedBills(f.id, '2026-11-01');
    const starts = ['2026-11-01', '2026-12-01'];
    const old = await Promise.all(starts.map((day) => periodBill(f.id, day)));
    expect(dateOnly(old[0].tradeDate)).toBe('2026-10-17');
    const deposit = (await loadBills(f.id)).find((b) => b.billTerm === '押金')!;
    expect(toMoneyStr(deposit.receivableAmount)).toBe('3000.00');
    const paid = await receipts(deposit.id);
    const summary = async (billCode: string, amount: string) => {
      const res = await req('GET', `/api/v1/finance/bills/balance-summary?keyword=${encodeURIComponent(billCode)}`, { token: adminToken });
      expect(res.status).toBe(200);
      expect(res.json.data.income).toMatchObject({ receivable: amount, pendingRecv: amount });
    };
    for (const b of old) await summary(b.billCode, '3000.00');
    const exchanged = await f.submit(adminToken, extras ? { newDepositMoney: '3200.00', serviceFee: '50.00' } : {});
    expect(exchanged.status).toBe(200);
    const childId = exchanged.json.data.id;
    const fresh = await Promise.all(starts.map((day) => periodBill(childId, day)));
    const oldAfter = await Promise.all(starts.map((day) => periodBill(f.id, day)));
    expect(oldAfter.map((b) => b.id)).toEqual(old.map((b) => b.id));
    for (const b of oldAfter) {
      expect(b.billStatus).toBe('CANCELLED');
      await summary(b.billCode, '0.00');
    }
    const cancelled = oldAfter[0];
    expect([toMoneyStr(cancelled.receivableAmount), toMoneyStr(cancelled.realAmount), toMoneyStr(cancelled.debtAmount)])
      .toEqual(['3000.00', '0.00', '0.00']);
    expect(cancelled.items).toEqual(old[0].items);
    const denied = await req('POST', `/api/v1/finance/bills/${cancelled.id}/settle`, { token: adminToken,
      headers: { 'idempotency-key': `313-${randomUUID()}` }, body: { paymentMethodCode: 'CASH', tradeAmount: '1.00',
        transactionAt: '2026-11-01T08:00:00Z', evidencePictureUrls: [], version: cancelled.version } });
    expect(denied.status).toBe(409);
    expect(denied.json.error).toMatchObject({ code: 'STATE_TRANSITION_INVALID', message: 'Cannot settle bill in status CANCELLED' });
    const depositAfter = (await loadBills(f.id)).find(b => b.id === deposit.id)!;
    expect(depositAfter).toEqual(await transferredBill(deposit, depositAfter, exchanged));
    expect(await receipts(deposit.id)).toEqual(paid);
    const bothContracts = [...await loadBills(f.id), ...await loadBills(childId)];
    const rents = bothContracts.filter((b) => b.billStatus !== 'CANCELLED')
      .flatMap((b) => b.items.filter((i) => i.level1Code === '121' && i.level2Code === 'rent')
        .map((i) => [dateOnly(i.periodStart ?? b.billPeriodStart), toMoneyStr(i.amount)]))
      .filter(([start]) => start >= starts[0] && start <= '2026-12-31').sort();
    expect(rents).toEqual(starts.map((day) => [day, '3600.00']));
    expect(toMoneyStr(rents.reduce((sum, [, amount]) => sum.plus(amount), toDecimal(0)))).toBe('7200.00');
    for (const [index, bill] of fresh.entries()) {
      const added = index === 0 && extras;
      expect(bill.items.map((i) => [i.level2Code, toMoneyStr(i.amount)]).sort()).toEqual(
        [['rent', '3600.00'], ...(added ? [['deposit', '200.00'], ['tenant_service', '50.00']] : [])].sort());
      await summary(bill.billCode, added ? '3850.00' : '3600.00');
    }
  });

  it.each([
    { priceUnit: 'PER_HALF_MONTH', price: '1000.00', expected: ['2000.00', '2000.00'] },
    { priceUnit: 'PER_MONTH', price: '1000.00', expected: ['1000.00', '1000.00'] },
    { priceUnit: 'PER_DAY', price: '100.00', expected: ['3100.00', '2800.00'] },
    { priceUnit: 'PER_SQM_MONTH', price: '10.00', expected: ['202.50', '202.50'] },
  ])('续约沿用 $priceUnit：预览、保存的合同分期与房租应收一致', async ({ priceUnit, price, expected }) => {
    const room = await createRoom('续约单位');
    if (priceUnit === 'PER_SQM_MONTH') {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.room.update({ where: { id: room.roomId }, data: { insideAreaSqm: '20.25' } }));
    }
    const parentId = await registerTenant(room, { priceUnit, leasePrice: price });
    await signContract(parentId);
    const parent = await req('GET', `/api/v1/contracts/${parentId}`, { token: adminToken });
    expect(parent.status).toBe(200);
    const preview = await req('POST', '/api/v1/contracts/preview-bills', {
      token: adminToken,
      body: {
        ...room, previewPurpose: 'RENEWAL', leaseStarttime: '2027-01-01', leaseEndtime: '2027-02-28', paymentMethod: 1,
        leasePrice: parent.json.data.rentPrice, priceUnit: parent.json.data.priceUnit, depositMoney: '0.00',
        applyEarnestDeduction: false,
      },
    });
    expect(preview.status).toBe(200);
    expect(preview.json.data.stages.map((s: { stageTotalAmount: string }) => s.stageTotalAmount)).toEqual(expected);
    const renewed = await req('POST', `/api/v1/contracts/${parentId}/renew`, {
      token: adminToken,
      body: {
        newContractEnd: '2027-02-28', newRentPrice: price, paymentMethodCode: 'monthly',
        // 旧调用不传单位也不能把沿用的半月价当作月租。
        ...(priceUnit !== 'PER_HALF_MONTH' ? { priceUnit } : {}),
        version: parent.json.data.version,
      },
    });
    expect(renewed.status).toBe(201);
    expect([renewed.json.data.rentPrice, renewed.json.data.priceUnit]).toEqual([price, priceUnit]);
    expect((await loadStages(renewed.json.data.id)).map((s) => toMoneyStr(s.stageAmount))).toEqual(expected);
    expect((await loadBills(renewed.json.data.id)).map((b) => toMoneyStr(b.receivableAmount))).toEqual(expected);
  });

  it.each([
    { mode: 'RE_SIGN', priceUnit: 'PER_HALF_MONTH', expectedUnit: 'PER_HALF_MONTH', monthly: '2000.00' },
    { mode: 'ORIGINAL_TERMS', priceUnit: 'PER_MONTH', expectedUnit: 'PER_HALF_MONTH', monthly: '2000.00' },
    { mode: 'RE_SIGN', priceUnit: 'PER_MONTH', expectedUnit: 'PER_MONTH', monthly: '1000.00' },
  ])('换房 $mode 按 $expectedUnit 出账；转租不改价时沿用该单位', async ({ mode, priceUnit, expectedUnit, monthly }) => {
    const source = await createRoom('换房单位-原房');
    const target = await createRoom('换房单位-新房');
    const parentId = await registerTenant(source, { depositMoney: '0.00', priceUnit: 'PER_HALF_MONTH', leasePrice: '1000.00' });
    await signContract(parentId);
    const parent = await req('GET', `/api/v1/contracts/${parentId}`, { token: adminToken });
    expect(parent.status).toBe(200);
    const exchanged = await req('POST', `/api/v1/contracts/${parentId}/exchange`, {
      token: adminToken,
      body: {
        mode, targetRoomId: target.roomId, exchangeDate: '2026-11-01',
        newRentPrice: mode === 'RE_SIGN' ? '1000.00' : '1500.00',
        priceUnit,
        paymentMethodCode: 'monthly', newDepositMoney: '0.00', version: parent.json.data.version,
      },
    });
    expect(exchanged.status).toBe(200);
    const child = exchanged.json.data;
    expect([child.rentPrice, child.priceUnit]).toEqual(['1000.00', expectedUnit]);
    expect((await loadBills(child.id)).map((b) => toMoneyStr(b.receivableAmount))).toEqual([monthly, monthly]);
    expect((await periodBill(parentId, '2026-11-01')).billStatus).toBe('CANCELLED');
    expect((await periodBill(child.id, '2026-11-01')).items.map((i) => [i.level2Code, toMoneyStr(i.amount)]))
      .toEqual([['rent', monthly]]);
    const transferred = await req('POST', `/api/v1/contracts/${child.id}/sublease`, {
      token: adminToken,
      body: {
        subleaseDate: '2026-12-01', newTenantName: `${TEST_PREFIX} 承接转租`,
        newTenantPhone: nextPhone(), version: child.version,
      },
    });
    expect(transferred.status).toBe(200);
    expect([transferred.json.data.rentPrice, transferred.json.data.priceUnit]).toEqual(['1000.00', expectedUnit]);
  });

  it('续约押金补差 ≤ 0：不生成押金单，只有 12 期房租', async () => {
    const room = await createRoom('renew-nodep');
    const parentId = await registerTenant(room, {});
    await signContract(parentId);
    const detail = await req('GET', `/api/v1/contracts/${parentId}`, { token: adminToken });
    expect(detail.status, JSON.stringify(detail.json)).toBe(200);
    const renew = await req('POST', `/api/v1/contracts/${parentId}/renew`, {
      token: adminToken,
      body: {
        newContractEnd: '2027-12-31',
        newRentPrice: '3000.00',
        // 新押金 2000 < 旧押金 3000，补差为负 → 不生成押金单。
        newDepositMoney: '2000.00',
        paymentMethodCode: 'monthly',
        freeRentDays: 0,
        advanceDays: 15,
        version: detail.json.data.version,
      },
    });
    expect(renew.status, JSON.stringify(renew.json)).toBe(201);
    const renewedId = renew.json.data.id as string;
    const renewedBills = await loadBills(renewedId);
    expect(renewedBills).toHaveLength(12);
    expect(renewedBills.every((bill) => bill.billTerm !== '押金')).toBe(true);
  });

  it('房东重算：已结算押金单，未改押金只改 advanceDay 不报 400，改押金金额报 400', async () => {
    seq += 1;
    const res = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `${TEST_PREFIX}-LD-UPD-${seq}`,
        doorNumber: `${TEST_PREFIX}-LD-UPD-${seq}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: `${TEST_PREFIX} 房东更新${seq}`,
        landlordPhone: nextPhone(),
        hostingStartTime: '2026-01-01',
        hostingEndTime: '2026-12-31',
        joePrice: '2000.00',
        depositMoney: '2000.00',
        paymentMethod: 1,
        advanceType: 'ADVANCE',
        advanceDays: 5,
      },
    });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const housingId = res.json.data?.id as string;
    createdHousingIds.push(housingId);
    const landlordContractId = res.json.data?.landlordContractId as string;

    // 模拟已结算押金单（直接落库，绕开 PAYABLE 收付口径差异）。
    const depBill = (await loadBills(landlordContractId)).find((bill) => bill.billTerm === '押金')!;
    expect(depBill).toBeTruthy();
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.financeBill.update({
        where: { id: depBill.id },
        data: { billStatus: 'SETTLED', realAmount: '2000.00' },
      });
    });

    const detail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(detail.status, JSON.stringify(detail.json)).toBe(200);

    // 未改押金，只改 advanceDay → 不报 400。
    const ok = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: { version: detail.json.data.version, needRemakeBill: true, advanceDay: 20 },
    });
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);

    // 改押金金额（2000 → 4000）→ 已结算押金单金额不一致报 400。
    const detail2 = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const bad = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: { version: detail2.json.data.version, needRemakeBill: true, depositMoney: '4000.00' },
    });
    expect(bad.status, JSON.stringify(bad.json)).toBe(400);
  });

  it('续约：新合同第 1 期应收日 2027-01-01、第 2 期 2027-01-17，押金补差单列，旧合同账单不变', async () => {
    const room = await createRoom('renew');
    const parentId = await registerTenant(room, {});
    await signContract(parentId);
    const beforeBills = await loadBills(parentId);
    expect(beforeBills).toHaveLength(13);

    const detail = await req('GET', `/api/v1/contracts/${parentId}`, { token: adminToken });
    expect(detail.status, JSON.stringify(detail.json)).toBe(200);
    const renew = await req('POST', `/api/v1/contracts/${parentId}/renew`, {
      token: adminToken,
      body: {
        newContractEnd: '2027-12-31',
        newRentPrice: '3000.00',
        newDepositMoney: '4000.00',
        paymentMethodCode: 'monthly',
        freeRentDays: 0,
        advanceDays: 15,
        version: detail.json.data.version,
      },
    });
    expect(renew.status, JSON.stringify(renew.json)).toBe(201);
    const renewedId = renew.json.data.id as string;
    const renewedBills = await loadBills(renewedId);
    expect(renewedBills).toHaveLength(13);
    expect(renewedBills[0]?.billTerm).toBe('押金');
    expect(toMoneyStr(renewedBills[0]!.receivableAmount)).toBe('1000.00');
    const rentBills = renewedBills.slice(1);
    expect(rentBills[0]?.billTerm).toBe('1/12期');
    expect(dateOnly(rentBills[0]!.tradeDate)).toBe('2027-01-01');
    expect(dateOnly(rentBills[1]!.tradeDate)).toBe('2027-01-17');
    expect(rentBills).toHaveLength(12);

    const afterBills = await loadBills(parentId);
    expect(
      afterBills.map((bill) => ({
        term: bill.billTerm,
        amount: toMoneyStr(bill.receivableAmount),
        status: bill.billStatus,
      })),
    ).toEqual(
      beforeBills.map((bill) => ({
        term: bill.billTerm,
        amount: toMoneyStr(bill.receivableAmount),
        status: bill.billStatus,
      })),
    );
  });

  it('退房：新形态押金单已收→应退 3000；未收→不算应退且作为未收押金计入欠款', async () => {
    // (a) 押金单已全额收款。
    const paidRoom = await createRoom('co-paid');
    const paidContractId = await registerTenant(paidRoom, {});
    await signContract(paidContractId);
    const paidBills = await loadBills(paidContractId);
    const paidDeposit = paidBills.find((bill) => bill.billTerm === '押金')!;
    await settleBill(paidDeposit.id, '3000.00', paidDeposit.version);
    const paidPreview = await req(
      'GET',
      `/api/v1/contracts/${paidContractId}/checkout-preview?actualCheckoutDate=2026-01-01`,
      { token: adminToken },
    );
    expect(paidPreview.status, JSON.stringify(paidPreview.json)).toBe(200);
    expect(paidPreview.json.data.depositHeld).toBe('3000.00');

    // (b) 押金单未收：不是应退；先付第 1 期房租，使未收项只剩押金。
    const unpaidRoom = await createRoom('co-unpaid');
    const unpaidContractId = await registerTenant(unpaidRoom, {});
    await signContract(unpaidContractId);
    const unpaidBills = await loadBills(unpaidContractId);
    const firstRent = unpaidBills.find((bill) => bill.billTerm === '1/12期')!;
    await settleBill(firstRent.id, '3000.00', firstRent.version);
    const unpaidPreview = await req(
      'GET',
      `/api/v1/contracts/${unpaidContractId}/checkout-preview?actualCheckoutDate=2026-01-01`,
      { token: adminToken },
    );
    expect(unpaidPreview.status, JSON.stringify(unpaidPreview.json)).toBe(200);
    expect(unpaidPreview.json.data.depositHeld).toBe('0.00');
    expect(unpaidPreview.json.data.unpaidBillsTotal).toBe('3000.00');
    // 未收押金不算应退：净额为负（租客仍欠公司），未把 3000 作为退款加回。
    expect(toDecimal(unpaidPreview.json.data.netRefundOrCollect).isNegative()).toBe(true);
    expect(unpaidPreview.json.data.netRefundOrCollect).not.toBe('3000.00');
  });

  it('退房旧形态：第 1 期账单内 121/deposit 明细仍按已收押金汇总', async () => {
    const room = await createRoom('co-legacy');
    const contractId = await registerTenant(room, { depositMoney: '0.00' });
    const contract = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.contractTreaty.findFirst({ where: { id: contractId }, select: { id: true, storeId: true, housingId: true, roomId: true } }),
    );
    expect(contract).toBeTruthy();
    const depositSubj = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.feeSubject.findFirst({ where: { groupCode: '121', subjectCode: 'deposit' } }),
    );
    const rentSubj = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.feeSubject.findFirst({ where: { groupCode: '121', subjectCode: 'rent' } }),
    );
    expect(depositSubj).toBeTruthy();
    expect(rentSubj).toBeTruthy();

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const billId = randomUUID();
      await tx.financeBill.create({
        data: {
          id: billId,
          companyId: DEMO_IDS.companyAlpha,
          billCode: `ZD-OLD-${billId.slice(0, 8)}`,
          storeId: contract!.storeId,
          housingId: contract!.housingId,
          roomId: contract!.roomId,
          contractId: contract!.id,
          sourceType: 'CONTRACT_CYCLE',
          tradeDirection: 'RECEIVABLE',
          counterpartyType: 'TENANT',
          counterpartyName: `${TEST_PREFIX} 旧形态`,
          propertyAddressSnapshot: `${TEST_PREFIX} 示例小区`,
          houseCodeSnapshot: `${TEST_PREFIX}-OLD`,
          billTerm: '1/1期',
          billPeriodStart: new Date('2026-02-01T00:00:00.000Z'),
          billPeriodEnd: new Date('2026-02-28T00:00:00.000Z'),
          tradeDate: new Date('2026-02-01T00:00:00.000Z'),
          receivableAmount: '6000.00',
          realAmount: '6000.00',
          debtAmount: '0.00',
          billStatus: 'SETTLED',
        },
      });
      const depositItemId = randomUUID();
      await tx.financeBillItem.createMany({
        data: [
          {
            id: randomUUID(),
            companyId: DEMO_IDS.companyAlpha,
            billId,
            billItemCode: `ZDMX-OLD-R-${billId.slice(0, 6)}`,
            feeSubjectId: rentSubj!.id,
            level1Code: '121',
            level2Code: 'rent',
            tradeDirection: 'RECEIVABLE',
            itemTradeDate: new Date('2026-02-01T00:00:00.000Z'),
            amount: '3000.00',
            realAmount: '3000.00',
            costBearingParty: 'TENANT',
          },
          {
            id: depositItemId,
            companyId: DEMO_IDS.companyAlpha,
            billId,
            billItemCode: `ZDMX-OLD-D-${billId.slice(0, 6)}`,
            feeSubjectId: depositSubj!.id,
            level1Code: '121',
            level2Code: 'deposit',
            tradeDirection: 'RECEIVABLE',
            itemTradeDate: new Date('2026-02-01T00:00:00.000Z'),
            amount: '3000.00',
            realAmount: '3000.00',
            costBearingParty: 'TENANT',
          },
        ],
      });
      const flowId = randomUUID();
      await tx.financeFlowRecord.create({
        data: {
          id: flowId,
          companyId: DEMO_IDS.companyAlpha,
          serialNumber: `LS-OLD-${flowId.slice(0, 8)}`,
          walletId: DEMO_IDS.walletAlpha,
          storeId: contract!.storeId,
          tradeDirection: 'RECEIVABLE',
          paymentMethodCode: 'cash',
          tradeAmount: '6000.00',
          auditStatus: 'APPROVED',
          reviewStatus: 'APPROVED',
          ledgerStatus: 'SPLIT_SUCCESS',
          transactionAt: new Date('2026-02-01T12:00:00.000Z'),
        },
      });
      await tx.financeFlowAllocation.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          flowId,
          billId,
          billItemId: depositItemId,
          allocatedAmount: '3000.00',
        },
      });
    });

    const depositHeld = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const c = await tx.contractTreaty.findFirstOrThrow({ where: { id: contractId } });
      return computeCheckoutDeposit(tx, c);
    });
    expect(depositHeld).toBe('3000.00');
  });

  it('隔离：同房间存在独立押金单时，定金抵扣仍只认 DEPOSIT_EARNEST', async () => {
    const room = await createRoom('earnest');
    await registerTenant(room, {});
    const earnestSubj = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.feeSubject.findFirst({ where: { groupCode: '121', subjectCode: 'deposit' } }),
    );
    expect(earnestSubj).toBeTruthy();
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const roomRow = await tx.room.findFirstOrThrow({ where: { id: room.roomId } });
      await tx.room.update({ where: { id: room.roomId }, data: { leaseState: 'RESERVED' } });
      const bill = await tx.financeBill.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          billCode: `ZD-EARN-${randomUUID().slice(0, 8)}`,
          storeId: roomRow.storeId,
          housingId: room.housingId,
          roomId: room.roomId,
          sourceType: 'DEPOSIT_EARNEST',
          tradeDirection: 'RECEIVABLE',
          counterpartyType: 'TENANT',
          counterpartyName: `${TEST_PREFIX} 定金客`,
          propertyAddressSnapshot: `${TEST_PREFIX} 示例小区`,
          houseCodeSnapshot: `${TEST_PREFIX}-EARN`,
          billTerm: '定金锁定',
          tradeDate: new Date('2026-01-01T00:00:00.000Z'),
          receivableAmount: '500.00',
          realAmount: '0.00',
          debtAmount: '500.00',
          billStatus: 'PENDING',
        },
      });
      await tx.financeBillItem.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          billId: bill.id,
          billItemCode: `ZDMX-EARN-${randomUUID().slice(0, 6)}`,
          feeSubjectId: earnestSubj!.id,
          level1Code: '121',
          level2Code: 'deposit',
          tradeDirection: 'RECEIVABLE',
          itemTradeDate: new Date('2026-01-01T00:00:00.000Z'),
          amount: '500.00',
          costBearingParty: 'TENANT',
        },
      });
    });

    const deduction = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      (contractService as unknown as {
        getRoomEarnestDeductionInTx: (tx: unknown, roomId: string) => Promise<string>;
      }).getRoomEarnestDeductionInTx(tx, room.roomId),
    );
    expect(deduction).toBe('500.00');
  });
});

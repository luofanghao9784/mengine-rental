import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Prisma } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { hashPassword, toMoneyStr } from '@mengine/domain-rules';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

/** 验收口径：docs/qft-replica/acceptance/batch3-landlord-contract-guard.md */

function requireE2ESeedPassword(): string {
  const value = process.env.E2E_SEED_PASSWORD;
  if (!value) {
    throw new Error('E2E_SEED_PASSWORD must be set for landlord-contract-guard.spec.ts');
  }
  return value;
}

const SEED_PASSWORD = requireE2ESeedPassword();
const LANDLORD_SEED_DEPOSIT = '5200.00';
const PERIOD1_NET_WITHOUT_FEE = '11500.00';
const PERIOD1_NET_WITH_FEE = '11300.00';
/** 押金单列后重算出的期 1 账单（房租 − 维修/扣款）。 */
const PERIOD1_BILL_WITHOUT_FEE = '8500.00';
const PERIOD1_BILL_WITH_FEE = '8300.00';
const GROSS_STAGE = '9000.00';
const GROSS_STAGE_WITH_WITHDRAW_FEE = '9200.00';
const LEGACY_STAGE1_NET_STORED = '11500.00';
const PERIOD_DEPOSIT = '3000.00';
const REPAIR = '500.00';
const WITHDRAW_FEE_ROW = { costName: '测试-勿用 扣除', costMoney: '200.00' } as const;

type ApiResult = {
  status: number;
  json: {
    data?: Record<string, unknown> & {
      version?: number;
      depositMoney?: string;
      tokens?: { accessToken?: string };
      landlordContract?: {
        bills?: Array<{ billTerm: string; receivableAmount: string }>;
        rentStages?: Array<{ payCount: number; stageAmount: string }>;
      };
      rentStages?: Array<{ payCount: number; stageAmount: string }>;
    };
    error?: { message?: string; code?: string };
  };
};

describe('房东合同越权修改守卫与 costMethod 口径', () => {
  let app: NestFastifyApplication;
  let tenantPrisma: TenantPrismaService;
  let adminToken = '';
  let betaAdminToken = '';
  let storeManagerToken = '';
  let butlerToken = '';
  let salesmanToken = '';
  let salesmanMemberId = '';
  const selfTenantContractId = DEMO_IDS.contractAlphaTenant1;
  let readOnlyToken = '';
  let noModuleToken = '';
  let otherStoreToken = '';
  const createdHousingIds: string[] = [];
  const createdPositionIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdMemberIds: string[] = [];
  let seq = 0;

  async function req(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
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
    const text = res.body;
    const json = text ? (JSON.parse(text) as ApiResult['json']) : {};
    return { status: res.statusCode, json };
  }

  function nextPhone(): string {
    seq += 1;
    return `1380000${String(seq).padStart(4, '0')}`;
  }

  function coreSlice(moneyVisible: boolean, opts?: { salesmanSelfBypass?: boolean; butlerSelfBypass?: boolean }) {
    const salesmanSelfBypass = opts?.salesmanSelfBypass ?? false;
    const butlerSelfBypass = opts?.butlerSelfBypass ?? false;
    return {
      landlordFields: {
        landlordName: true,
        landlordPhone: false,
        purchasePrice: moneyVisible,
        houseDeposit: moneyVisible,
      },
      tenantFields: {
        tenantName: true,
        tenantPhone: false,
        leasePrice: moneyVisible,
        tenantDeposit: moneyVisible,
        assistantName: true,
      },
      creatorSelfBypass: false,
      salesmanSelfBypass,
      butlerSelfBypass,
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
    dataRange: 'SELF' | 'STORE';
    authCodes: string[];
    moneyVisible: boolean;
    storeId: string;
    departmentId: string;
    displayName: string;
    salesmanSelfBypass?: boolean;
    butlerSelfBypass?: boolean;
  }): Promise<{ token: string; memberId: string }> {
    const pos = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: input.roleCode,
        roleName: input.roleName,
        dataRange: input.dataRange,
        viewHousingDataMode: 1,
        authCodes: input.authCodes,
        fieldMaskingConfig: {
          viewHouseJoePrice: input.moneyVisible,
          viewHouseDepositMoney: input.moneyVisible,
          viewLeasePrice: input.moneyVisible,
          viewTenantsDepositMoney: input.moneyVisible,
        },
        corePermissions: {
          WHOLE: coreSlice(input.moneyVisible, {
            salesmanSelfBypass: input.salesmanSelfBypass,
            butlerSelfBypass: input.butlerSelfBypass,
          }),
          JOINT: coreSlice(input.moneyVisible, {
            salesmanSelfBypass: input.salesmanSelfBypass,
            butlerSelfBypass: input.butlerSelfBypass,
          }),
          CENTRALIZED: coreSlice(input.moneyVisible, {
            salesmanSelfBypass: input.salesmanSelfBypass,
            butlerSelfBypass: input.butlerSelfBypass,
          }),
        },
        visibleRangePolicy: visibleRange([input.storeId]),
      },
    });
    expect(pos.status).toBe(201);
    const positionId = pos.json.data?.id as string;
    createdPositionIds.push(positionId);

    const userId = randomUUID();
    const memberId = randomUUID();
    createdUserIds.push(userId);
    createdMemberIds.push(memberId);
    const username = `${input.roleCode.toLowerCase()}@demo.local`;
    await tenantPrisma.runtime.userAccount.create({
      data: {
        id: userId,
        username,
        realName: input.displayName,
        phoneEncrypted: `enc-${userId}`,
        phoneHash: `ph-${userId}`,
        phoneMasked: '138****0000',
        passwordHash: hashPassword(SEED_PASSWORD),
        status: 'ACTIVE',
      },
    });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: memberId,
          companyId: DEMO_IDS.companyAlpha,
          userId,
          displayName: input.displayName,
          userNumber: input.roleCode,
          departmentId: input.departmentId,
          storeId: input.storeId,
          positionId,
          employmentStatus: 'ACTIVE',
        },
      });
    });

    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: username, password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.status).toBe(200);
    return { token: login.json.data?.tokens?.accessToken as string, memberId };
  }

  async function rejectLandlordUpdate(token: string, contractId: string, via: 'PATCH' | 'PUT') {
    const url =
      via === 'PATCH' ? `/api/v1/contracts/${contractId}` : `/api/v1/contracts/${contractId}/tenant`;
    const res = await req(via, url, {
      token,
      body: { depositMoney: '99999.00', remark: '测试-勿用 越权' },
    });
    expect(res.status).toBe(400);
    expect(res.json.error?.message).toBe('该接口仅用于租客合同，房东合同请通过房东登记修改');
    const text = JSON.stringify(res.json);
    expect(text.includes('99999')).toEqual(false);
    expect(text.includes(LANDLORD_SEED_DEPOSIT)).toEqual(false);
  }

  async function seedLegacyLandlordNetOnly(
    period1Net = PERIOD1_NET_WITHOUT_FEE,
  ): Promise<{ housingId: string; contractId: string }> {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-LCG-${stamp}`,
        doorNumber: `LCG-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '测试-勿用 房东',
        landlordPhone: nextPhone(),
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: PERIOD_DEPOSIT,
        paymentMethod: -1,
        extendType: 3,
        extendRepairAmount: REPAIR,
        irregularPayList: [
          {
            payCount: 1,
            startDate: '2027-01-01',
            endDate: '2027-06-30',
            dueDate: '2027-01-01',
            stageAmount: GROSS_STAGE,
          },
          {
            payCount: 2,
            startDate: '2027-07-01',
            endDate: '2027-12-31',
            dueDate: '2027-07-01',
            stageAmount: GROSS_STAGE,
          },
        ],
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data?.id as string;
    createdHousingIds.push(housingId);

    let contractId = '';
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
        select: { id: true },
      });
      if (!lc) {
        throw new Error('登记后未找到房东合同');
      }
      contractId = lc.id;
      await tx.contractTreaty.update({
        where: { id: lc.id },
        data: {
          irregularPayConfig: [
            {
              payCount: 1,
              startDate: '2027-01-01',
              endDate: '2027-06-30',
              dueDate: '2027-01-01',
              netPayableOrReceivable: period1Net,
            },
            {
              payCount: 2,
              startDate: '2027-07-01',
              endDate: '2027-12-31',
              dueDate: '2027-07-01',
              netPayableOrReceivable: GROSS_STAGE,
            },
          ] as Prisma.InputJsonValue,
        },
      });
      await tx.financeBill.deleteMany({ where: { housingId, tradeDirection: 'PAYABLE' } });
      await tx.contractRentStage.deleteMany({ where: { contractId: lc.id } });
    });
    return { housingId, contractId };
  }

  /** 旧净额合同：未打 GROSS、库内分期存净额、有第 1 期应付账单；不走重算。 */
  async function seedLegacyLandlordUnremarkedNetDisplay(
    withdrawCostMethod: number | string,
    period1BillAmount: string,
  ): Promise<{ housingId: string; contractId: string }> {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-LCG-OLD-${stamp}`,
        doorNumber: `LCG-OLD-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '测试-勿用 旧净额展示',
        landlordPhone: nextPhone(),
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: PERIOD_DEPOSIT,
        paymentMethod: -1,
        extendType: 3,
        extendRepairAmount: REPAIR,
        irregularPayList: [
          {
            payCount: 1,
            startDate: '2027-01-01',
            endDate: '2027-06-30',
            dueDate: '2027-01-01',
            stageAmount: GROSS_STAGE,
          },
          {
            payCount: 2,
            startDate: '2027-07-01',
            endDate: '2027-12-31',
            dueDate: '2027-07-01',
            stageAmount: GROSS_STAGE,
          },
        ],
      },
    });
    expect(reg.status).toBe(201);
    const regData = reg.json.data as { id: string; rooms?: Array<{ id: string }> };
    const housingId = regData.id;
    createdHousingIds.push(housingId);

    let contractId = '';
    let roomId = '';
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const room = await tx.room.findFirst({
        where: { housingId, deletedAt: null },
        select: { id: true },
        orderBy: { createdAt: 'asc' },
      });
      if (!room) {
        throw new Error('登记后未找到房间');
      }
      roomId = room.id;
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
        select: { id: true, contractExtrasJson: true },
      });
      if (!lc) {
        throw new Error('登记后未找到房东合同');
      }
      contractId = lc.id;
      const extras =
        lc.contractExtrasJson && typeof lc.contractExtrasJson === 'object' && !Array.isArray(lc.contractExtrasJson)
          ? { ...(lc.contractExtrasJson as Record<string, unknown>) }
          : {};
      delete extras.rentStageAmountKind;

      await tx.contractTreaty.update({
        where: { id: lc.id },
        data: {
          contractExtrasJson: extras as Prisma.InputJsonValue,
          depositMoney: new Prisma.Decimal(PERIOD_DEPOSIT),
          repairPlanType: 3,
          repairPlanAmount: new Prisma.Decimal(REPAIR),
          withdrawTermsSnapshot: [
            { ...WITHDRAW_FEE_ROW, costMethod: withdrawCostMethod },
          ] as Prisma.InputJsonValue,
          irregularPayConfig: [
            {
              payCount: 1,
              startDate: '2027-01-01',
              endDate: '2027-06-30',
              dueDate: '2027-01-01',
              netPayableOrReceivable: LEGACY_STAGE1_NET_STORED,
            },
            {
              payCount: 2,
              startDate: '2027-07-01',
              endDate: '2027-12-31',
              dueDate: '2027-07-01',
              netPayableOrReceivable: GROSS_STAGE,
            },
          ] as Prisma.InputJsonValue,
        },
      });

      await tx.contractRentStage.deleteMany({ where: { contractId: lc.id } });
      await tx.contractRentStage.createMany({
        data: [
          {
            companyId: DEMO_IDS.companyAlpha,
            contractId: lc.id,
            payCount: 1,
            startDate: new Date('2027-01-01T00:00:00Z'),
            endDate: new Date('2027-06-30T00:00:00Z'),
            dueDate: new Date('2027-01-01T00:00:00Z'),
            freeRentDays: 0,
            stageAmount: LEGACY_STAGE1_NET_STORED,
          },
          {
            companyId: DEMO_IDS.companyAlpha,
            contractId: lc.id,
            payCount: 2,
            startDate: new Date('2027-07-01T00:00:00Z'),
            endDate: new Date('2027-12-31T00:00:00Z'),
            dueDate: new Date('2027-07-01T00:00:00Z'),
            freeRentDays: 0,
            stageAmount: GROSS_STAGE,
          },
        ],
      });

      await tx.financeBill.deleteMany({ where: { housingId, tradeDirection: 'PAYABLE' } });
      const feeSubject = await tx.feeSubject.findFirst({ where: { isActive: true }, select: { id: true } });
      if (!feeSubject) {
        throw new Error('缺少 feeSubject');
      }
      await tx.financeBill.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          billCode: `QFT-LCG-BILL-${stamp}`,
          storeId: DEMO_IDS.storePudong,
          housingId,
          roomId,
          contractId: lc.id,
          sourceType: 'CONTRACT_CYCLE',
          tradeDirection: 'PAYABLE',
          counterpartyType: 'LANDLORD',
          counterpartyName: '测试-勿用 旧净额展示',
          propertyAddressSnapshot: '测试-勿用 地址',
          houseCodeSnapshot: `QFT-LCG-OLD-${stamp}`,
          billTerm: '第1期',
          billPeriodStart: new Date('2027-01-01T00:00:00Z'),
          billPeriodEnd: new Date('2027-06-30T00:00:00Z'),
          tradeDate: new Date('2027-01-01T00:00:00Z'),
          receivableAmount: period1BillAmount,
          realAmount: '0.00',
          debtAmount: period1BillAmount,
          billStatus: 'PENDING',
          salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
          items: {
            create: {
              companyId: DEMO_IDS.companyAlpha,
              billItemCode: `QFT-LCG-ITEM-${stamp}`,
              feeSubjectId: feeSubject.id,
              level1Code: 'expend',
              level2Code: 'rent',
              tradeDirection: 'PAYABLE',
              itemTradeDate: new Date('2027-01-01T00:00:00Z'),
              periodStart: new Date('2027-01-01T00:00:00Z'),
              periodEnd: new Date('2027-06-30T00:00:00Z'),
              amount: period1BillAmount,
              costBearingParty: 'LANDLORD',
            },
          },
        },
      });
    });
    return { housingId, contractId };
  }

  async function seedLegacyLandlordWithWithdrawSnapshot(
    withdrawCostMethod: number | string,
    period1Net: string,
  ): Promise<{ housingId: string; contractId: string }> {
    const seeded = await seedLegacyLandlordNetOnly(period1Net);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.contractTreaty.update({
        where: { id: seeded.contractId },
        data: {
          withdrawTermsSnapshot: [
            { ...WITHDRAW_FEE_ROW, costMethod: withdrawCostMethod },
          ] as Prisma.InputJsonValue,
          repairPlanType: 3,
          repairPlanAmount: new Prisma.Decimal(REPAIR),
        },
      });
    });
    return seeded;
  }

  async function redoLandlordBills(
    housingId: string,
    opts?: { withdraw?: Array<{ costName: string; costMethod: number; costMoney: string }> },
  ) {
    const detail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(detail.status).toBe(200);
    const remake = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: detail.json.data?.version,
        needRemakeBill: true,
        paymentMethod: -1,
        depositMoney: PERIOD_DEPOSIT,
        extendType: 3,
        extendRepairAmount: REPAIR,
        ...(opts?.withdraw ? { withdraw: opts.withdraw } : {}),
      },
    });
    expect(remake.status).toBe(200);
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

    const adminLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(adminLogin.status).toBe(200);
    adminToken = adminLogin.json.data?.tokens?.accessToken as string;

    const betaLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyBeta },
    });
    expect(betaLogin.status).toBe(200);
    betaAdminToken = betaLogin.json.data?.tokens?.accessToken as string;

    const stamp = Date.now().toString().slice(-6);
    const manager = await createStaff({
      roleCode: `QFT-LCG-MGR-${stamp}`,
      roleName: `测试-勿用 店长${stamp}`,
      dataRange: 'STORE',
      authCodes: [
        'contract:treaty:create',
        'contract:treaty:view',
        'lease:housing:view',
        'lease:housing:write',
        'joint_tenant_update',
        'joint_housing_tenant_update',
      ],
      moneyVisible: true,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 店长',
    });
    storeManagerToken = manager.token;

    const butler = await createStaff({
      roleCode: `QFT-LCG-BUTLER-${stamp}`,
      roleName: `测试-勿用 管家${stamp}`,
      dataRange: 'STORE',
      authCodes: [
        'contract:treaty:create',
        'contract:treaty:view',
        'lease:housing:view',
        'lease:housing:write',
        'joint_tenant_update',
        'joint_housing_tenant_update',
      ],
      moneyVisible: true,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 管家',
    });
    butlerToken = butler.token;

    const salesman = await createStaff({
      roleCode: `QFT-LCG-SALES-${stamp}`,
      roleName: `测试-勿用 业务员${stamp}`,
      dataRange: 'SELF',
      authCodes: [
        'contract:treaty:create',
        'contract:treaty:view',
        'lease:housing:view',
        'lease:housing:write',
        'joint_tenant_update',
        'joint_housing_tenant_update',
      ],
      moneyVisible: false,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 业务员',
      salesmanSelfBypass: true,
    });
    salesmanToken = salesman.token;
    salesmanMemberId = salesman.memberId;

    const reader = await createStaff({
      roleCode: `QFT-LCG-READ-${stamp}`,
      roleName: `测试-勿用 只读${stamp}`,
      dataRange: 'STORE',
      authCodes: ['contract:treaty:view', 'lease:housing:view'],
      moneyVisible: false,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 只读',
    });
    readOnlyToken = reader.token;

    const noModule = await createStaff({
      roleCode: `QFT-LCG-NONE-${stamp}`,
      roleName: `测试-勿用 无签约${stamp}`,
      dataRange: 'STORE',
      authCodes: ['finance:flow:view'],
      moneyVisible: false,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 无签约',
    });
    noModuleToken = noModule.token;

    const otherStore = await createStaff({
      roleCode: `QFT-LCG-OTH-${stamp}`,
      roleName: `测试-勿用 他店${stamp}`,
      dataRange: 'STORE',
      authCodes: ['contract:treaty:create', 'contract:treaty:view', 'lease:housing:view'],
      moneyVisible: true,
      storeId: DEMO_IDS.storeXuhui,
      departmentId: DEMO_IDS.deptAlphaXuhui,
      displayName: '测试-勿用 他店',
    });
    otherStoreToken = otherStore.token;

  });

  afterAll(async () => {
    for (const id of createdMemberIds) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.companyMember.deleteMany({ where: { id } });
      });
    }
    for (const id of createdUserIds) {
      await tenantPrisma.runtime.userAccount.deleteMany({ where: { id } });
    }
    for (const id of createdPositionIds) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.positionRole.deleteMany({ where: { id } });
      });
    }
    for (const housingId of createdHousingIds) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.housing.updateMany({ where: { id: housingId }, data: { deletedAt: new Date() } });
      });
    }
    await app?.close();
  });

  it('清单1/2：R1 与 R3 可改本店租客合同，PATCH/PUT 均不能改房东合同', async () => {
    const original = await req('GET', `/api/v1/contracts/${DEMO_IDS.contractAlphaTenant1}`, { token: adminToken });
    const originalRemark = original.json.data?.internalRemark as string | null | undefined;

    const detail = await req('GET', `/api/v1/contracts/${DEMO_IDS.contractAlphaTenant1}`, { token: adminToken });
    const version = detail.json.data?.version as number;
    const patchOk = await req('PATCH', `/api/v1/contracts/${DEMO_IDS.contractAlphaTenant1}`, {
      token: adminToken,
      body: { version, internalRemark: '测试-勿用 R1 备注' },
    });
    expect(patchOk.status).toBe(200);

    const mgrDetail = await req('GET', `/api/v1/contracts/${DEMO_IDS.contractAlphaTenant1}`, {
      token: storeManagerToken,
    });
    const mgrPatch = await req('PATCH', `/api/v1/contracts/${DEMO_IDS.contractAlphaTenant1}`, {
      token: storeManagerToken,
      body: { version: mgrDetail.json.data?.version, internalRemark: '测试-勿用 R3 备注' },
    });
    expect(mgrPatch.status).toBe(200);

    await rejectLandlordUpdate(adminToken, DEMO_IDS.contractAlphaLandlord1, 'PATCH');
    await rejectLandlordUpdate(adminToken, DEMO_IDS.contractAlphaLandlord1, 'PUT');
    await rejectLandlordUpdate(storeManagerToken, DEMO_IDS.contractAlphaLandlord1, 'PUT');

    const afterDeposit = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const row = await tx.contractTreaty.findUnique({
        where: { id: DEMO_IDS.contractAlphaLandlord1 },
        select: { depositMoney: true },
      });
      return toMoneyStr(row!.depositMoney);
    });
    expect(afterDeposit).toBe(LANDLORD_SEED_DEPOSIT);

    const rollbackDetail = await req('GET', `/api/v1/contracts/${DEMO_IDS.contractAlphaTenant1}`, {
      token: adminToken,
    });
    const rollback = await req('PATCH', `/api/v1/contracts/${DEMO_IDS.contractAlphaTenant1}`, {
      token: adminToken,
      body: { version: rollbackDetail.json.data?.version, internalRemark: originalRemark ?? null },
    });
    expect(rollback.status).toBe(200);
  });

  it('清单3：R4 可改自己名下租客合同，不能改他人或房东合同', async () => {
    const adminDetail = await req('GET', `/api/v1/contracts/${selfTenantContractId}`, { token: adminToken });
    expect(adminDetail.status).toBe(200);
    const assign = await req('PATCH', `/api/v1/contracts/${selfTenantContractId}`, {
      token: adminToken,
      body: {
        version: adminDetail.json.data?.version,
        salesmanMemberId,
        helperMemberId: salesmanMemberId,
        housekeeperMemberId: salesmanMemberId,
      },
    });
    expect(assign.status).toBe(200);

    const ownDetail = await req('GET', `/api/v1/contracts/${selfTenantContractId}`, { token: salesmanToken });
    expect(ownDetail.status).toBe(200);
    const ownPatch = await req('PATCH', `/api/v1/contracts/${selfTenantContractId}`, {
      token: salesmanToken,
      body: { version: ownDetail.json.data?.version, internalRemark: '测试-勿用 业务员本人' },
    });
    expect(ownPatch.status).toBe(200);

    const otherPatch = await req('PATCH', `/api/v1/contracts/${DEMO_IDS.contractAlphaPendingBefore}`, {
      token: salesmanToken,
      body: { version: 1, internalRemark: '测试-勿用 越权他人' },
    });
    expect(otherPatch.status).toBe(404);

    const rej = await req('PUT', `/api/v1/contracts/${DEMO_IDS.contractAlphaLandlord1}/tenant`, {
      token: salesmanToken,
      body: { depositMoney: '99999.00' },
    });
    expect(rej.status).toBe(404);
    expect(JSON.stringify(rej.json).includes(LANDLORD_SEED_DEPOSIT)).toEqual(false);

    const rollback = await req('PATCH', `/api/v1/contracts/${selfTenantContractId}`, {
      token: adminToken,
      body: {
        version: ownPatch.json.data?.version ?? adminDetail.json.data?.version,
        salesmanMemberId: DEMO_IDS.memberAlphaAgent,
        helperMemberId: null,
        housekeeperMemberId: DEMO_IDS.memberAlphaAgent,
      },
    });
    expect(rollback.status).toBe(200);
  });

  it('清单4：R6 只读对 PATCH 与 PUT 均 403', async () => {
    const patch = await req('PATCH', `/api/v1/contracts/${DEMO_IDS.contractAlphaTenant1}`, {
      token: readOnlyToken,
      body: { internalRemark: '测试-勿用' },
    });
    const put = await req('PUT', `/api/v1/contracts/${DEMO_IDS.contractAlphaTenant1}/tenant`, {
      token: readOnlyToken,
      body: { internalRemark: '测试-勿用' },
    });
    expect(patch.status).toBe(403);
    expect(put.status).toBe(403);
  });

  it('清单5：R7 无 contract:treaty:create 时 403 先于类型校验', async () => {
    const patch = await req('PATCH', `/api/v1/contracts/${DEMO_IDS.contractAlphaLandlord1}`, {
      token: noModuleToken,
      body: { depositMoney: '99999.00' },
    });
    expect(patch.status).toBe(403);
  });

  it('R5 管家：不能经租客合同接口改房东合同', async () => {
    await rejectLandlordUpdate(butlerToken, DEMO_IDS.contractAlphaLandlord1, 'PATCH');
    await rejectLandlordUpdate(butlerToken, DEMO_IDS.contractAlphaLandlord1, 'PUT');
  });

  it('清单6/7：R8 他店与 R9 他公司均为 404', async () => {
    const r8 = await req('PUT', `/api/v1/contracts/${DEMO_IDS.contractAlphaLandlord1}/tenant`, {
      token: otherStoreToken,
      body: { depositMoney: '99999.00' },
    });
    expect(r8.status).toBe(404);
    const r9 = await req('PATCH', `/api/v1/contracts/${DEMO_IDS.contractAlphaLandlord1}`, {
      token: betaAdminToken,
      body: { depositMoney: '99999.00' },
    });
    expect(r9.status).toBe(404);
  });

  it('金额：不规则旧净额无 withdraw 重算期1应付为 8500（押金单列后手算）', async () => {
    const { housingId } = await seedLegacyLandlordNetOnly();
    await redoLandlordBills(housingId);
    const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const bill1 = after.json.data?.landlordContract?.bills?.find((b) => b.billTerm === '第1期');
    expect(bill1?.receivableAmount).toBe(PERIOD1_BILL_WITHOUT_FEE);
  });

  it.each([
    {
      label: '整数 costMethod 1',
      costMethod: 1,
      period1Net: PERIOD1_NET_WITH_FEE,
      period1Bill: PERIOD1_BILL_WITH_FEE,
      apiWithdraw: [{ ...WITHDRAW_FEE_ROW, costMethod: 1 }],
    },
    {
      label: '库内字符串 "1"',
      costMethod: '1',
      period1Net: PERIOD1_NET_WITH_FEE,
      period1Bill: PERIOD1_BILL_WITH_FEE,
      apiWithdraw: undefined,
    },
  ] as const)(
    '金额（重算后 GROSS）：withdraw $label 期1账单 $period1Bill 且展示毛租 9000',
    async ({ costMethod, period1Net, period1Bill, apiWithdraw }) => {
      const { housingId } = await seedLegacyLandlordWithWithdrawSnapshot(costMethod, period1Net);
      await redoLandlordBills(housingId, apiWithdraw ? { withdraw: [...apiWithdraw] } : undefined);
      const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
      const bill1 = after.json.data?.landlordContract?.bills?.find((b) => b.billTerm === '第1期');
      expect(bill1?.receivableAmount).toBe(period1Bill);
      const stage1 = after.json.data?.landlordContract?.rentStages?.find((s) => s.payCount === 1);
      expect(stage1?.stageAmount).toBe(GROSS_STAGE);
    },
  );

  it('金额（重算后 GROSS）：库内 costMethod "1.0" 重算期1为 8500', async () => {
    const { housingId } = await seedLegacyLandlordWithWithdrawSnapshot('1.0', PERIOD1_NET_WITHOUT_FEE);
    await redoLandlordBills(housingId);
    const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const bill1 = after.json.data?.landlordContract?.bills?.find((b) => b.billTerm === '第1期');
    expect(bill1?.receivableAmount).toBe(PERIOD1_BILL_WITHOUT_FEE);
    const stage1 = after.json.data?.landlordContract?.rentStages?.find((s) => s.payCount === 1);
    expect(stage1?.stageAmount).toBe(GROSS_STAGE);
  });

  it.each([
    {
      label: '快照 "1.0"',
      costMethod: '1.0' as const,
      period1Bill: PERIOD1_NET_WITHOUT_FEE,
      expectedGross: GROSS_STAGE,
    },
    {
      label: '快照整数 1',
      costMethod: 1 as const,
      period1Bill: PERIOD1_NET_WITHOUT_FEE,
      expectedGross: GROSS_STAGE_WITH_WITHDRAW_FEE,
    },
    {
      label: '快照字符串 "1"',
      costMethod: '1' as const,
      period1Bill: PERIOD1_NET_WITHOUT_FEE,
      expectedGross: GROSS_STAGE_WITH_WITHDRAW_FEE,
    },
  ])(
    '旧净额未重算：GET /contracts/:id withdraw $label 第1期展示毛租 $expectedGross',
    async ({ costMethod, period1Bill, expectedGross }) => {
      const { contractId } = await seedLegacyLandlordUnremarkedNetDisplay(costMethod, period1Bill);
      const contract = await req('GET', `/api/v1/contracts/${contractId}`, { token: adminToken });
      expect(contract.status).toBe(200);
      const stage = contract.json.data?.rentStages?.find((s) => s.payCount === 1);
      expect(stage?.stageAmount).toBe(expectedGross);
    },
  );

  it('写入拒绝：房东更新 withdraw costMethod 为 1.0 时返回 400', async () => {
    const { housingId } = await seedLegacyLandlordNetOnly();
    const detail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const bad = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: detail.json.data?.version,
        needRemakeBill: false,
        withdraw: [{ costName: '测试-勿用 无效', costMethod: '1.0', costMoney: '100.00' }],
      },
    });
    expect(bad.status).toBe(400);
    expect(bad.json.error?.message).toMatch(/costMethod|整数/);
  });

  it('越权：PUT 房东合同改押金被拒且库内押金不变', async () => {
    const before = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const row = await tx.contractTreaty.findUnique({
        where: { id: DEMO_IDS.contractAlphaLandlord1 },
        select: { depositMoney: true, version: true },
      });
      return { deposit: toMoneyStr(row!.depositMoney), version: row!.version };
    });
    const rej = await req('PUT', `/api/v1/contracts/${DEMO_IDS.contractAlphaLandlord1}/tenant`, {
      token: adminToken,
      body: { version: before.version, depositMoney: '99999.00' },
    });
    expect(rej.status).toBe(400);
    const after = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const row = await tx.contractTreaty.findUnique({
        where: { id: DEMO_IDS.contractAlphaLandlord1 },
        select: { depositMoney: true },
      });
      return toMoneyStr(row!.depositMoney);
    });
    expect(after).toBe(before.deposit);
    expect(after).toBe(LANDLORD_SEED_DEPOSIT);
  });
});
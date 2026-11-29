import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type { PayOtherFeeRowSchema } from '@mengine/contracts';
import { hashPassword, toMoneyStr } from '@mengine/domain-rules';
import { Prisma } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

/**
 * 验收口径：docs/qft-replica/acceptance/batch3-landlord-irregular-freeze.md
 * 手算：毛租 9000.00，期 1 押金 3000.00，维修 500.00 → 净应付 11500.00。
 * 维修改 800.00 后重算：9000 + 3000 − 800 = 11200.00。
 */

function requireE2ESeedPassword(): string {
  const value = process.env.E2E_SEED_PASSWORD;
  if (!value) {
    throw new Error('E2E_SEED_PASSWORD must be set for landlord-irregular-freeze.spec.ts');
  }
  return value;
}

const SEED_PASSWORD = requireE2ESeedPassword();
const GROSS_RENT = '9000.00';
const PERIOD_DEPOSIT = '3000.00';
const REPAIR_BEFORE = '500.00';
const REPAIR_AFTER = '800.00';
const REGISTER_NET = '8500.00';
/** 旧数据注入用的历史净额（含押金 3000）。 */
const NET_BEFORE = '11500.00';
/** 押金单列后，重算期 1 账单 = 9000 - 800。 */
const NET_AFTER_REMAKE = '8200.00';
const PERIOD2_RENT = '9000.00';
const BILL_TOTAL_AFTER_REMAKE = '20200.00';
const STAGE_TOTAL = '18000.00';
const DEPOSIT_MINUS_REPAIR = '2200.00';

const HOSTING_START = '2027-01-01';
const HOSTING_END = '2027-12-31';
const PERIOD1 = { startDate: '2027-01-01', endDate: '2027-06-30', dueDate: '2027-01-01' };
const PERIOD2 = { startDate: '2027-07-01', endDate: '2027-12-31', dueDate: '2027-07-01' };

function moneyCents(value: string): number {
  const negative = value.startsWith('-');
  const [whole, frac = '00'] = value.replace('-', '').split('.');
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, '0').slice(0, 2));
  return negative ? -cents : cents;
}

function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

function sumMoney(values: string[]): string {
  return formatCents(values.reduce((acc, value) => acc + moneyCents(value), 0));
}

type JsonRecord = Record<string, unknown>;

type ApiResult = {
  status: number;
  json: {
    data?: JsonRecord & {
      id?: string;
      version?: number;
      tokens?: { accessToken?: string };
      rooms?: Array<{ id: string }>;
      landlordContract?: {
        id?: string;
        rentStages?: Array<{ payCount: number; stageAmount: string }>;
        bills?: Array<{ id: string; billTerm: string; receivableAmount: string; billStatus?: string }>;
      };
    };
    error?: { message?: string };
  };
};

describe('房东合同不规则付款旧净额冻结', () => {
  let app: NestFastifyApplication;
  let tenantPrisma: TenantPrismaService;
  let adminToken = '';
  let betaAdminToken = '';
  let storeManagerToken = '';
  let salesmanToken = '';
  let salesmanMemberId = '';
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

  function coreSlice(moneyVisible: boolean) {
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
    dataRange: 'SELF' | 'STORE';
    authCodes: string[];
    moneyVisible: boolean;
    storeId: string;
    departmentId: string;
    displayName: string;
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
          WHOLE: coreSlice(input.moneyVisible),
          JOINT: coreSlice(input.moneyVisible),
          CENTRALIZED: coreSlice(input.moneyVisible),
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

  async function registerIrregularLandlord(
    label: string,
    withdraw?: Array<z.input<typeof PayOtherFeeRowSchema>>,
  ): Promise<string> {
    const phone = nextPhone();
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-IF-${label}`,
        doorNumber: `IF-${label}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '测试-勿用 张三',
        landlordPhone: phone,
        hostingStartTime: HOSTING_START,
        hostingEndTime: HOSTING_END,
        joePrice: '3000.00',
        depositMoney: PERIOD_DEPOSIT,
        paymentMethod: -1,
        extendType: 3,
        extendRepairAmount: REPAIR_BEFORE,
        withdraw,
        irregularPayList: [
          { payCount: 1, ...PERIOD1, stageAmount: GROSS_RENT },
          { payCount: 2, ...PERIOD2, stageAmount: PERIOD2_RENT },
        ],
      },
    });
    expect(reg.status, `${label} 登记应成功`).toBe(201);
    const housingId = reg.json.data?.id as string;
    createdHousingIds.push(housingId);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const contract = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
        select: { id: true },
      });
      expect(contract, `${label} 应生成房东合同`).toBeTruthy();
      const bill = await tx.financeBill.findFirst({
        where: { contractId: contract!.id, billTerm: '第1期', deletedAt: null, billStatus: { not: 'CANCELLED' } },
      });
      const stage = await tx.contractRentStage.findFirst({
        where: { contractId: contract!.id, payCount: 1 },
      });
      expect(toMoneyStr(bill!.receivableAmount), `${label} 登记期 1 账单应为房租减维修（押金已单列）`).toBe(REGISTER_NET);
      expect(toMoneyStr(stage!.stageAmount), `${label} 登记期 1 分期应为毛租`).toBe(GROSS_RENT);
    });
    return housingId;
  }

  async function loadContract(housingId: string) {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const contract = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
      });
      expect(contract).toBeTruthy();
      return contract!;
    });
  }

  async function rewriteLegacyNet(
    housingId: string,
    config: unknown,
    options?: { paymentMethodCode?: string; stage1Amount?: string; clearConfig?: boolean },
  ) {
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const contract = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
      });
      expect(contract).toBeTruthy();
      const extras =
        contract!.contractExtrasJson &&
        typeof contract!.contractExtrasJson === 'object' &&
        !Array.isArray(contract!.contractExtrasJson)
          ? { ...(contract!.contractExtrasJson as JsonRecord) }
          : {};
      delete extras.rentStageAmountKind;
      await tx.contractTreaty.update({
        where: { id: contract!.id },
        data: {
          contractExtrasJson: extras as Prisma.InputJsonValue,
          irregularPayConfig: options?.clearConfig ? Prisma.JsonNull : (config as Prisma.InputJsonValue),
          ...(options?.paymentMethodCode ? { paymentMethodCode: options.paymentMethodCode } : {}),
        },
      });
      if (options?.stage1Amount) {
        await tx.contractRentStage.updateMany({
          where: { companyId: DEMO_IDS.companyAlpha, contractId: contract!.id, payCount: 1 },
          data: { stageAmount: options.stage1Amount },
        });
      }
      // 旧数据形态（4.2a 之前）：押金并入第 1 期账单（第 1 期含 121/deposit 明细），没有独立押金单。
      // 本 PR 的展示/回推只排除 4.2a 起新增的独立押金单，旧形态第 1 期账单本身含押金，
      // 故把登记时拆出的押金单并回第 1 期并撤销该押金单，才能忠实模拟「旧净额合同」。
      const depositBill = await tx.financeBill.findFirst({
        where: { companyId: DEMO_IDS.companyAlpha, contractId: contract!.id, billTerm: '押金', deletedAt: null },
      });
      if (depositBill) {
        await tx.financeBill.updateMany({
          where: { companyId: DEMO_IDS.companyAlpha, contractId: contract!.id, billTerm: '第1期', deletedAt: null },
          data: {
            receivableAmount: { increment: depositBill.receivableAmount },
            debtAmount: { increment: depositBill.receivableAmount },
          },
        });
        await tx.financeBill.update({ where: { id: depositBill.id }, data: { deletedAt: new Date() } });
      }
    });
  }

  async function activeBills(housingId: string) {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const contract = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
        select: { id: true },
      });
      return tx.financeBill.findMany({
        where: {
          contractId: contract!.id,
          deletedAt: null,
          billStatus: { not: 'CANCELLED' },
          tradeDirection: 'PAYABLE',
        },
        orderBy: { billTerm: 'asc' },
      });
    });
  }

  function stageOf(detail: ApiResult, payCount: number): string | undefined {
    return detail.json.data?.landlordContract?.rentStages?.find((row) => row.payCount === payCount)?.stageAmount;
  }

  function billOf(detail: ApiResult, billTerm: string): string | undefined {
    return detail.json.data?.landlordContract?.bills?.find(
      (row) => row.billTerm === billTerm && row.billStatus !== 'CANCELLED',
    )?.receivableAmount;
  }

  function assertNoBackCalculatedPlaintext(payload: unknown, scene: string) {
    const text = JSON.stringify(payload);
    expect(text.includes(GROSS_RENT), `${scene} 不得出现回推毛租 ${GROSS_RENT}`).toBe(false);
    expect(text.includes(NET_BEFORE), `${scene} 不得出现旧净额 ${NET_BEFORE}`).toBe(false);
    expect(text.includes(PERIOD_DEPOSIT), `${scene} 不得出现押金明文 ${PERIOD_DEPOSIT}`).toBe(false);
    expect(text.includes(NET_AFTER_REMAKE), `${scene} 不得出现重算净额 ${NET_AFTER_REMAKE}`).toBe(false);
    expect(text.includes('irregularPayConfig'), `${scene} 不得带回冻结后的 irregularPayConfig`).toBe(false);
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
      roleCode: `QFT-IF-MGR-${stamp}`,
      roleName: `测试-勿用 店长${stamp}`,
      dataRange: 'STORE',
      authCodes: ['lease:housing:view', 'lease:housing:write', 'finance:bill:view'],
      moneyVisible: true,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 店长',
    });
    storeManagerToken = manager.token;

    const salesman = await createStaff({
      roleCode: `QFT-IF-SALES-${stamp}`,
      roleName: `测试-勿用 业务员${stamp}`,
      dataRange: 'SELF',
      authCodes: ['lease:housing:view', 'lease:housing:write'],
      moneyVisible: false,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 业务员',
    });
    salesmanToken = salesman.token;
    salesmanMemberId = salesman.memberId;

    const reader = await createStaff({
      roleCode: `QFT-IF-READ-${stamp}`,
      roleName: `测试-勿用 只读${stamp}`,
      dataRange: 'STORE',
      authCodes: ['lease:housing:view'],
      moneyVisible: false,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 只读',
    });
    readOnlyToken = reader.token;

    const noModule = await createStaff({
      roleCode: `QFT-IF-NONE-${stamp}`,
      roleName: `测试-勿用 无模块${stamp}`,
      dataRange: 'STORE',
      authCodes: ['finance:flow:view'],
      moneyVisible: false,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 无模块',
    });
    noModuleToken = noModule.token;

    const otherStore = await createStaff({
      roleCode: `QFT-IF-OTH-${stamp}`,
      roleName: `测试-勿用 他店${stamp}`,
      dataRange: 'STORE',
      authCodes: ['lease:housing:view', 'lease:housing:write'],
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
    for (const id of createdHousingIds) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.housing.updateMany({ where: { id }, data: { deletedAt: new Date() } });
      });
    }
    await app?.close();
  });

  it('金额核对：仅保存改月付和维修后冻结毛租，重算账单为8200（押金单列）', async () => {
    const housingId = await registerIrregularLandlord('flow');
    await rewriteLegacyNet(housingId, [
      { payCount: 1, ...PERIOD1, netPayableOrReceivable: NET_BEFORE },
      { payCount: 2, ...PERIOD2, netPayableOrReceivable: PERIOD2_RENT },
    ]);
    const before = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const saveOnly = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: before.json.data?.version,
        needRemakeBill: false,
        paymentMethod: 1,
        extendType: 3,
        extendRepairAmount: REPAIR_AFTER,
      },
    });
    expect(saveOnly.status, '仅保存应成功').toBe(200);

    const saved = await loadContract(housingId);
    const extras = saved.contractExtrasJson as JsonRecord;
    expect(extras.rentStageAmountKind, '仅保存后应打上 GROSS').toBe('GROSS');
    const rows = saved.irregularPayConfig as Array<{ payCount: number; stageAmount?: string }>;
    expect(rows.find((row) => row.payCount === 1)?.stageAmount, '期 1 应冻结为毛租').toBe(GROSS_RENT);
    expect(rows.find((row) => row.payCount === 2)?.stageAmount, '期 2 应冻结为毛租').toBe(PERIOD2_RENT);
    const billsAfterSave = await activeBills(housingId);
    expect(
      toMoneyStr(billsAfterSave.find((bill) => bill.billTerm === '第1期')!.receivableAmount),
      '仅保存不得改账单净额',
    ).toBe(NET_BEFORE);

    const afterSave = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const remake = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: { version: afterSave.json.data?.version, needRemakeBill: true, paymentMethod: -1 },
    });
    expect(remake.status, '改回不规则并重算应成功').toBe(200);
    const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(stageOf(after, 1), '重算后期 1 当期租金仍是毛租').toBe(GROSS_RENT);
    expect(billOf(after, '第1期'), '重算后期 1 账单为 9000-800（押金单列）').toBe(NET_AFTER_REMAKE);
    expect(stageOf(after, 2), '期 2 当期租金仍是毛租').toBe(PERIOD2_RENT);
    expect(billOf(after, '第2期'), '期 2 无押金无首期维修').toBe(PERIOD2_RENT);

    const bills = await activeBills(housingId);
    const billAmounts = bills.map((bill) => toMoneyStr(bill.receivableAmount));
    const stages = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const contract = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
        select: { id: true },
      });
      return tx.contractRentStage.findMany({
        where: { contractId: contract!.id },
        orderBy: { payCount: 'asc' },
      });
    });
    const stageAmounts = stages.map((stage) => toMoneyStr(stage.stageAmount));
    const billTotal = sumMoney(billAmounts);
    const stageTotal = sumMoney(stageAmounts);
    expect(billTotal, '账单应付合计等于各期毛租加押金减维修').toBe(BILL_TOTAL_AFTER_REMAKE);
    expect(stageTotal, '分期毛租合计').toBe(STAGE_TOTAL);
    expect(formatCents(moneyCents(billTotal) - moneyCents(stageTotal)), '差额等于押金减维修').toBe(DEPOSIT_MINUS_REPAIR);
    expect(formatCents(moneyCents(PERIOD_DEPOSIT) - moneyCents(REPAIR_AFTER)), '押金 3000 减维修 800').toBe(
      DEPOSIT_MINUS_REPAIR,
    );
  });

  it('缺起止日的旧行仅保存后仍保留且不打GROSS', async () => {
    const housingId = await registerIrregularLandlord('rows');
    const legacy = [
      { payCount: 1, ...PERIOD1, netPayableOrReceivable: NET_BEFORE },
      {
        payCount: 2,
        netPayableOrReceivable: PERIOD2_RENT,
        legacyNote: '测试-勿用 缺日期',
      },
    ];
    await rewriteLegacyNet(housingId, legacy);
    const before = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const saveOnly = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: before.json.data?.version,
        needRemakeBill: false,
        extendType: 3,
        extendRepairAmount: REPAIR_AFTER,
      },
    });
    expect(saveOnly.status, '缺日期旧配置仍应能仅保存').toBe(200);
    const saved = await loadContract(housingId);
    const extras = (saved.contractExtrasJson ?? {}) as JsonRecord;
    expect(extras.rentStageAmountKind, '未全部转换成功时不得打 GROSS').toBeUndefined();
    const rows = saved.irregularPayConfig as Array<{ payCount: number; legacyNote?: string; netPayableOrReceivable?: string }>;
    expect(rows, '两行都必须还在').toHaveLength(2);
    expect(rows.find((row) => row.payCount === 2)?.legacyNote, '缺起止日的旧行不得被丢弃').toBe('测试-勿用 缺日期');
    expect(rows.find((row) => row.payCount === 1)?.netPayableOrReceivable, '完整行的净额也要原样保留').toBe(NET_BEFORE);
    const bills = await activeBills(housingId);
    expect(toMoneyStr(bills.find((bill) => bill.billTerm === '第1期')!.receivableAmount), '账单净额不变').toBe(NET_BEFORE);
  });

  it('请求自带合法新分期时坏期号不阻断重算', async () => {
    const housingId = await registerIrregularLandlord('badcount');
    await rewriteLegacyNet(housingId, [
      {
        payCount: '2x',
        ...PERIOD1,
        netPayableOrReceivable: NET_BEFORE,
      },
    ]);
    const before = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const remake = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: before.json.data?.version,
        needRemakeBill: true,
        paymentMethod: -1,
        extendType: 3,
        extendRepairAmount: REPAIR_AFTER,
        irregularPayList: [
          { payCount: 1, ...PERIOD1, stageAmount: '8000.00' },
          { payCount: 2, ...PERIOD2, stageAmount: '7000.00' },
        ],
      },
    });
    expect(remake.status, '完整新分期应返回 200 而不是被旧期号打成 400').toBe(200);
    const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(stageOf(after, 1), '期 1 按新列表毛租 8000').toBe('8000.00');
    expect(billOf(after, '第1期'), '期 1 账单 8000-800（押金单列）').toBe('7200.00');
    expect(stageOf(after, 2), '期 2 按新列表毛租 7000').toBe('7000.00');
    expect(billOf(after, '第2期'), '期 2 无押金无首期维修').toBe('7000.00');
  });

  it('配置行存毛租且分期表存净额时仅保存仍按旧条款冻结为9000', async () => {
    const housingId = await registerIrregularLandlord('grossrow');
    await rewriteLegacyNet(
      housingId,
      [
        { payCount: 1, ...PERIOD1, stageAmount: GROSS_RENT },
        { payCount: 2, ...PERIOD2, stageAmount: PERIOD2_RENT },
      ],
      { stage1Amount: NET_BEFORE },
    );
    const before = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const saveOnly = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: before.json.data?.version,
        needRemakeBill: false,
        extendType: 3,
        extendRepairAmount: REPAIR_AFTER,
      },
    });
    expect(saveOnly.status, '仅保存应成功').toBe(200);
    const afterSave = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(stageOf(afterSave, 1), '详情当期租金必须仍是毛租 9000，不能按新维修推成 9300').toBe(GROSS_RENT);
    expect(billOf(afterSave, '第1期'), '仅保存不得改账单净额').toBe(NET_BEFORE);
    const saved = await loadContract(housingId);
    expect((saved.contractExtrasJson as JsonRecord).rentStageAmountKind, '应打上 GROSS').toBe('GROSS');
    const remake = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: { version: afterSave.json.data?.version, needRemakeBill: true, paymentMethod: -1 },
    });
    expect(remake.status, '重算应成功').toBe(200);
    const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(stageOf(after, 1), '重算后期 1 当期租金仍是毛租').toBe(GROSS_RENT);
    expect(billOf(after, '第1期'), '重算后期 1 账单为 9000-800（押金单列）').toBe(NET_AFTER_REMAKE);
  });

  it('非法其他费用金额仅保存返回400且详情仍可打开', async () => {
    const housingId = await registerIrregularLandlord('badfee');
    const beforeContract = await loadContract(housingId);
    const beforeSnapshot = JSON.stringify(beforeContract.otherExpensesSnapshot);
    const before = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(before.status, '保存前详情应能打开').toBe(200);
    const saveOnly = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: before.json.data?.version,
        needRemakeBill: false,
        coverWithdraw: [{ costName: '测试-勿用 坏金额', costMethod: 1, costMoney: 'abc' }],
      },
    });
    const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect({ save: saveOnly.status, detail: after.status }, '非法金额必须返回 400，详情仍应能打开').toEqual({
      save: 400,
      detail: 200,
    });
    const saved = await loadContract(housingId);
    expect(JSON.stringify(saved.otherExpensesSnapshot), '快照必须保持原样').toBe(beforeSnapshot);
    const nullFee = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: before.json.data?.version,
        needRemakeBill: false,
        coverWithdraw: null,
      },
    });
    expect(nullFee.status, 'coverWithdraw 为 null 必须返回 400，不再当成未传').toBe(400);
    const afterNull = await loadContract(housingId);
    expect(JSON.stringify(afterNull.otherExpensesSnapshot), '拒绝 null 后快照仍不变').toBe(beforeSnapshot);
    const objectFee = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: before.json.data?.version,
        needRemakeBill: false,
        withdraw: { costName: '测试-勿用 扣款', costMethod: 1, costMoney: '200.00' },
      },
    });
    expect(objectFee.status, 'withdraw 为对象必须返回 400').toBe(400);
    const afterObject = await loadContract(housingId);
    expect(afterObject.withdrawTermsSnapshot, '拒绝非数组后退租扣款快照仍不变').toEqual(
      beforeContract.withdrawTermsSnapshot,
    );
  });

  it('expendBillList 提交新分期时坏期号不阻断重算', async () => {
    const housingId = await registerIrregularLandlord('expend');
    await rewriteLegacyNet(housingId, [
      { payCount: '2x', ...PERIOD1, netPayableOrReceivable: NET_BEFORE },
    ]);
    const before = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const remake = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: before.json.data?.version,
        needRemakeBill: true,
        paymentMethod: -1,
        extendType: 3,
        extendRepairAmount: REPAIR_AFTER,
        expendBillList: [
          { payCount: 1, ...PERIOD1, stageAmount: '8000.00' },
          { payCount: 2, ...PERIOD2, stageAmount: '7000.00' },
        ],
      },
    });
    expect(remake.status, 'expendBillList 新分期应返回 200 而不是被旧期号打成 400').toBe(200);
    const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(stageOf(after, 1), '期 1 按新列表毛租 8000').toBe('8000.00');
    expect(billOf(after, '第1期'), '期 1 账单 8000-800（押金单列）').toBe('7200.00');
    expect(billOf(after, '第2期'), '期 2 无押金无首期维修').toBe('7000.00');
  });

  it('仅改退租扣款也会冻结并写入快照', async () => {
    const housingId = await registerIrregularLandlord('fee');
    await rewriteLegacyNet(housingId, [
      { payCount: 1, ...PERIOD1, netPayableOrReceivable: NET_BEFORE },
      { payCount: 2, ...PERIOD2, netPayableOrReceivable: PERIOD2_RENT },
    ]);
    const before = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const saveOnly = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: before.json.data?.version,
        needRemakeBill: false,
        withdraw: [
          {
            costName: '测试-勿用 扣款',
            costMethod: 1,
            costMoney: '200.00',
            dicId: '测试-勿用-dic',
            feeSubjectId: '00000000-0000-4000-8000-0000000000aa',
            remark: '测试-勿用 备注',
          },
        ],
      },
    });
    expect(saveOnly.status, '只改退租扣款应能仅保存').toBe(200);
    const saved = await loadContract(housingId);
    const extras = saved.contractExtrasJson as JsonRecord;
    expect(extras.rentStageAmountKind, '费用变化也应冻结并打 GROSS').toBe('GROSS');
    const rows = saved.irregularPayConfig as Array<{ payCount: number; stageAmount?: string }>;
    expect(rows.find((row) => row.payCount === 1)?.stageAmount, '回推必须用改费用前的旧条款，毛租仍是 9000').toBe(
      GROSS_RENT,
    );
    const snapshot = saved.withdrawTermsSnapshot as Array<{
      costName?: string;
      costMoney?: string;
      dicId?: string;
      feeSubjectId?: string;
      remark?: string;
    }>;
    expect(snapshot?.[0]?.costName, '退租条款快照应随合同写入').toBe('测试-勿用 扣款');
    expect(String(snapshot?.[0]?.costMoney), '快照金额为本次提交的 200').toBe('200.00');
    expect(snapshot?.[0]?.dicId, '快照保留 dicId').toBe('测试-勿用-dic');
    expect(snapshot?.[0]?.feeSubjectId, '快照保留 feeSubjectId').toBe('00000000-0000-4000-8000-0000000000aa');
    expect(snapshot?.[0]?.remark, '快照保留 remark').toBe('测试-勿用 备注');
    const bills = await activeBills(housingId);
    expect(toMoneyStr(bills.find((bill) => bill.billTerm === '第1期')!.receivableAmount), '仅保存不改账单').toBe(
      NET_BEFORE,
    );
  });

  it('仅改退租扣款备注不冻结旧净额分期且更新快照', async () => {
    const originalFee = {
      costName: '测试-勿用 扣款',
      costMethod: 2,
      costMoney: '200.00',
      remark: '测试-勿用 旧备注',
    };
    const revisedFee = { ...originalFee, remark: '测试-勿用 新备注' };
    const housingId = await registerIrregularLandlord('fee-remark', [originalFee]);
    await rewriteLegacyNet(
      housingId,
      [
        { payCount: 1, ...PERIOD1, netPayableOrReceivable: NET_BEFORE },
        { payCount: 2, ...PERIOD2, netPayableOrReceivable: '8800.00' },
      ],
      { stage1Amount: NET_BEFORE },
    );

    const beforeContract = await loadContract(housingId);
    expect((beforeContract.contractExtrasJson as JsonRecord).rentStageAmountKind).toBeUndefined();
    expect(beforeContract.withdrawTermsSnapshot).toEqual([originalFee]);
    const before = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(before.status).toBe(200);
    expect(stageOf(before, 1), '保存前详情当期租金为毛租').toBe(GROSS_RENT);

    const saveOnly = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: before.json.data?.version,
        needRemakeBill: false,
        withdraw: [revisedFee],
      },
    });
    expect(saveOnly.status, '只改备注应能仅保存').toBe(200);

    const saved = await loadContract(housingId);
    expect((saved.contractExtrasJson as JsonRecord).rentStageAmountKind, '只改备注不得打上 GROSS').toBeUndefined();
    expect(JSON.stringify(saved.irregularPayConfig), '旧分期配置应逐字节不变').toBe(
      JSON.stringify(beforeContract.irregularPayConfig),
    );
    expect(saved.withdrawTermsSnapshot, '快照只更新备注').toEqual([revisedFee]);

    const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(after.status).toBe(200);
    expect(billOf(after, '第1期'), '第 1 期账单仍为旧净额 11500.00').toBe(NET_BEFORE);
    expect(stageOf(after, 1), '保存后详情当期租金仍为 9000.00').toBe(GROSS_RENT);
  });

  it('未标记的非不规则合同仅保存后详情当期租金仍按旧条款', async () => {
    const housingId = await registerIrregularLandlord('plain');
    await rewriteLegacyNet(housingId, [], {
      paymentMethodCode: '1',
      stage1Amount: NET_BEFORE,
      clearConfig: true,
    });
    const beforeBills = await activeBills(housingId);
    const beforeBillId = beforeBills.find((bill) => bill.billTerm === '第1期')!.id;
    const before = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const saveOnly = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: before.json.data?.version,
        needRemakeBill: false,
        extendType: 3,
        extendRepairAmount: REPAIR_AFTER,
      },
    });
    expect(saveOnly.status, '非不规则合同仅保存应成功').toBe(200);
    const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(stageOf(after, 1), '当期租金必须按写入账单时的旧维修 500 回推为 9000，而不是按新维修 800 得到 9300').toBe(
      GROSS_RENT,
    );
    expect(billOf(after, '第1期'), '账单净额保持写入时的旧净额 11500').toBe(NET_BEFORE);
    const saved = await loadContract(housingId);
    expect(saved.irregularPayConfig, '非不规则合同不得凭空写入不规则配置').toBeNull();
    expect((saved.contractExtrasJson as JsonRecord).rentStageAmountKind, '展示口径与冻结一样打上 GROSS').toBe('GROSS');
    const bills = await activeBills(housingId);
    expect(bills.find((bill) => bill.billTerm === '第1期')!.id, '仅保存不得替换账单').toBe(beforeBillId);
  });

  it('不删除存量分期时仅保存后详情当期租金仍为毛租', async () => {
    const housingId = await registerIrregularLandlord('keep');
    await rewriteLegacyNet(
      housingId,
      [
        { payCount: 1, ...PERIOD1, netPayableOrReceivable: NET_BEFORE },
        { payCount: 2, ...PERIOD2, netPayableOrReceivable: PERIOD2_RENT },
      ],
      { stage1Amount: NET_BEFORE },
    );
    const beforeBills = await activeBills(housingId);
    const beforeBillIds = beforeBills.map((bill) => bill.id);
    const stageCountBefore = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const contract = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
        select: { id: true },
      });
      return tx.contractRentStage.count({ where: { contractId: contract!.id } });
    });
    expect(stageCountBefore, '存量分期必须先存在').toBe(2);
    const before = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const saveOnly = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: before.json.data?.version,
        needRemakeBill: false,
        paymentMethod: 1,
        extendType: 3,
        extendRepairAmount: REPAIR_AFTER,
      },
    });
    expect(saveOnly.status, '保留存量分期的仅保存应成功').toBe(200);
    const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(stageOf(after, 1), '重算前详情当期租金仍是毛租 9000').toBe(GROSS_RENT);
    expect(billOf(after, '第1期'), '重算前账单净额不变').toBe(NET_BEFORE);
    const stageCountAfter = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const contract = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
        select: { id: true },
      });
      return tx.contractRentStage.count({ where: { contractId: contract!.id } });
    });
    expect(stageCountAfter, '仅保存不得删除存量分期').toBe(2);
    const bills = await activeBills(housingId);
    expect(bills.map((bill) => bill.id), '仅保存不得替换存量账单').toEqual(beforeBillIds);
  });

  it('已是GROSS的合同再次仅保存不规则配置逐字节不变', async () => {
    const housingId = await registerIrregularLandlord('gross');
    let beforeText = '';
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const contract = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
      });
      const rows = (contract!.irregularPayConfig as JsonRecord[]).map((row) => ({
        ...row,
        sourceNote: '测试-勿用 已冻结',
      }));
      await tx.contractTreaty.update({
        where: { id: contract!.id },
        data: { irregularPayConfig: rows as Prisma.InputJsonValue },
      });
      const stored = await tx.contractTreaty.findFirst({
        where: { id: contract!.id },
        select: { irregularPayConfig: true, contractExtrasJson: true },
      });
      expect((stored!.contractExtrasJson as JsonRecord).rentStageAmountKind).toBe('GROSS');
      beforeText = JSON.stringify(stored!.irregularPayConfig);
    });
    const before = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const saveOnly = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: before.json.data?.version,
        needRemakeBill: false,
        extendType: 3,
        extendRepairAmount: REPAIR_AFTER,
      },
    });
    expect(saveOnly.status, '已是 GROSS 的合同再次仅保存应成功').toBe(200);
    const saved = await loadContract(housingId);
    expect(JSON.stringify(saved.irregularPayConfig), '已标记 GROSS 时不得再次冻结改写配置').toBe(beforeText);
    expect(toMoneyStr(saved.repairPlanAmount!), '维修条款本身仍要保存').toBe(REPAIR_AFTER);
  });

  it('从未有过不规则配置的合同仅保存后配置仍为null', async () => {
    const phone = nextPhone();
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: 'QFT-IF-none',
        doorNumber: 'IF-none',
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '测试-勿用 张三',
        landlordPhone: phone,
        hostingStartTime: HOSTING_START,
        hostingEndTime: HOSTING_END,
        joePrice: '3000.00',
        depositMoney: PERIOD_DEPOSIT,
        paymentMethod: 1,
        extendType: 3,
        extendRepairAmount: REPAIR_BEFORE,
      },
    });
    expect(reg.status, '月付登记应成功').toBe(201);
    const housingId = reg.json.data?.id as string;
    createdHousingIds.push(housingId);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const contract = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
      });
      await tx.contractTreaty.update({
        where: { id: contract!.id },
        data: { irregularPayConfig: Prisma.JsonNull },
      });
    });
    const before = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const saveOnly = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: before.json.data?.version,
        needRemakeBill: false,
        extendType: 3,
        extendRepairAmount: REPAIR_AFTER,
      },
    });
    expect(saveOnly.status, '没有不规则配置时仅保存应成功').toBe(200);
    const saved = await loadContract(housingId);
    expect(saved.irregularPayConfig, '不规则配置必须保持 null').toBeNull();
  });

  it('R1超管与R3店长仅保存后详情当期租金为毛租且账单净额不变', async () => {
    for (const [label, token] of [
      ['r1', adminToken],
      ['r3', storeManagerToken],
    ] as const) {
      const housingId = await registerIrregularLandlord(label);
      await rewriteLegacyNet(
        housingId,
        [
          { payCount: 1, ...PERIOD1, netPayableOrReceivable: NET_BEFORE },
          { payCount: 2, ...PERIOD2, netPayableOrReceivable: PERIOD2_RENT },
        ],
        { stage1Amount: NET_BEFORE },
      );
      const before = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token });
      expect(before.status, `${label} 应能查看本店房东`).toBe(200);
      const saveOnly = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
        token,
        body: {
          version: before.json.data?.version,
          needRemakeBill: false,
          paymentMethod: 1,
          extendType: 3,
          extendRepairAmount: REPAIR_AFTER,
        },
      });
      expect(saveOnly.status, `${label} 仅保存应成功`).toBe(200);
      const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token });
      expect(stageOf(after, 1), `${label} 详情当期租金为毛租`).toBe(GROSS_RENT);
      expect(billOf(after, '第1期'), `${label} 账单净额不变`).toBe(NET_BEFORE);
    }
  });

  it('R4业务员仅保存成功但详情金额为星号且响应审计不含回推明文', async () => {
    const housingId = await registerIrregularLandlord('r4');
    await rewriteLegacyNet(housingId, [
      { payCount: 1, ...PERIOD1, netPayableOrReceivable: NET_BEFORE },
      { payCount: 2, ...PERIOD2, netPayableOrReceivable: PERIOD2_RENT },
    ]);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.housing.update({ where: { id: housingId }, data: { salesmanMemberId } });
      await tx.room.updateMany({ where: { housingId }, data: { salesmanMemberId } });
      await tx.contractTreaty.updateMany({
        where: { housingId, rentType: 'LANDLORD_PAYABLE' },
        data: { salesmanMemberId },
      });
    });
    const before = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: salesmanToken });
    expect(before.status, '业务员应能看自己名下房东').toBe(200);
    const saveOnly = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: salesmanToken,
      body: {
        version: before.json.data?.version,
        needRemakeBill: false,
        paymentMethod: 1,
        extendType: 3,
        extendRepairAmount: REPAIR_AFTER,
      },
    });
    expect(saveOnly.status, '有修改权限的业务员仅保存应成功').toBe(200);
    assertNoBackCalculatedPlaintext(saveOnly.json, 'R4 更新响应');
    const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: salesmanToken });
    expect(after.status).toBe(200);
    expect(stageOf(after, 1), '金额不可见时当期租金为 ***').toBe('***');
    expect(billOf(after, '第1期'), '金额不可见时账单为 ***').toBe('***');
    expect(billOf(after, '第2期'), '后续期金额同样为 ***').toBe('***');
    assertNoBackCalculatedPlaintext(after.json, 'R4 详情');
    const audit = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.financialAuditLog.findFirst({
        where: { entityId: housingId, actorMemberId: salesmanMemberId, actionCode: 'HOUSING_UPDATED' },
        orderBy: { createdAt: 'desc' },
      }),
    );
    expect(audit, '仅保存应留下审计').toBeTruthy();
    expect(audit!.deltaAmount, '审计不得写入回推金额').toBeNull();
    assertNoBackCalculatedPlaintext(
      { afterState: audit!.afterState, beforeState: audit!.beforeState, deltaAmount: audit!.deltaAmount },
      'R4 审计',
    );
    const saved = await loadContract(housingId);
    const rows = saved.irregularPayConfig as Array<{ payCount: number; stageAmount?: string }>;
    expect(rows.find((row) => row.payCount === 1)?.stageAmount, '冻结结果来自库内净额，仍是毛租 9000').toBe(GROSS_RENT);
  });

  it('R6只读无金额能看详情星号但不能更新', async () => {
    const housingId = await registerIrregularLandlord('r6');
    await rewriteLegacyNet(housingId, [
      { payCount: 1, ...PERIOD1, netPayableOrReceivable: NET_BEFORE },
      { payCount: 2, ...PERIOD2, netPayableOrReceivable: PERIOD2_RENT },
    ]);
    const detail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: readOnlyToken });
    expect(detail.status, '只读岗位应能看详情').toBe(200);
    expect(stageOf(detail, 1), '无金额权限时当期租金为 ***').toBe('***');
    expect(billOf(detail, '第1期'), '无金额权限时账单为 ***').toBe('***');
    const update = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: readOnlyToken,
      body: { version: detail.json.data?.version, needRemakeBill: false, extendRepairAmount: REPAIR_AFTER },
    });
    expect(update.status, '只读岗位更新应 403').toBe(403);
  });

  it('R7无房东合同权限更新接口403', async () => {
    const housingId = await registerIrregularLandlord('r7');
    const update = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: noModuleToken,
      body: { needRemakeBill: false, extendRepairAmount: REPAIR_AFTER },
    });
    expect(update.status, '没有房东合同模块权限时更新应 403').toBe(403);
  });

  it('R8他店用户更新房东合同404', async () => {
    const housingId = await registerIrregularLandlord('r8');
    const detail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const update = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: otherStoreToken,
      body: { version: detail.json.data?.version, needRemakeBill: false, extendRepairAmount: REPAIR_AFTER },
    });
    expect(update.status, '他店用户更新本店房东合同应 404').toBe(404);
  });

  it('R9他公司管理员读取和更新都是404', async () => {
    const housingId = await registerIrregularLandlord('r9');
    const detail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: betaAdminToken });
    expect(detail.status, '他公司读取应 404').toBe(404);
    const update = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: betaAdminToken,
      body: { needRemakeBill: false, extendRepairAmount: REPAIR_AFTER },
    });
    expect(update.status, '他公司更新应 404').toBe(404);
  });

  it('R1与R4分别仅保存后由R1重算的账单金额一致', async () => {
    const run = async (label: string, saveToken: string, memberId?: string) => {
      const housingId = await registerIrregularLandlord(label);
      await rewriteLegacyNet(housingId, [
        { payCount: 1, ...PERIOD1, netPayableOrReceivable: NET_BEFORE },
        { payCount: 2, ...PERIOD2, netPayableOrReceivable: PERIOD2_RENT },
      ]);
      if (memberId) {
        await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
          await tx.housing.update({ where: { id: housingId }, data: { salesmanMemberId: memberId } });
          await tx.room.updateMany({ where: { housingId }, data: { salesmanMemberId: memberId } });
        });
      }
      const before = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: saveToken });
      expect(before.status).toBe(200);
      const saveOnly = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
        token: saveToken,
        body: {
          version: before.json.data?.version,
          needRemakeBill: false,
          paymentMethod: 1,
          extendType: 3,
          extendRepairAmount: REPAIR_AFTER,
        },
      });
      expect(saveOnly.status, `${label} 仅保存应成功`).toBe(200);
      if (saveToken === salesmanToken) {
        const masked = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: salesmanToken });
        expect(stageOf(masked, 1), 'R4 仅保存后详情金额仍是 ***').toBe('***');
        expect(billOf(masked, '第1期'), 'R4 账单金额是 ***').toBe('***');
      }
      const afterSave = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
      const remake = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
        token: adminToken,
        body: { version: afterSave.json.data?.version, needRemakeBill: true, paymentMethod: -1 },
      });
      expect(remake.status, `${label} 由超管重算应成功`).toBe(200);
      const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
      return { stage: stageOf(after, 1), bill: billOf(after, '第1期') };
    };

    const byAdmin = await run('cmp-r1', adminToken);
    const bySalesman = await run('cmp-r4', salesmanToken, salesmanMemberId);
    expect(byAdmin.bill, '只由 R1 操作的期 1 账单').toBe(NET_AFTER_REMAKE);
    expect(byAdmin.stage, '只由 R1 操作的期 1 毛租').toBe(GROSS_RENT);
    expect(bySalesman.bill, 'R4 仅保存后再由 R1 重算的账单必须与只由 R1 操作一致').toBe(byAdmin.bill);
    expect(bySalesman.stage, '两边冻结出的毛租必须一致').toBe(byAdmin.stage);
    expect(bySalesman.bill, '账单金额字面量 8200.00').toBe(NET_AFTER_REMAKE);
    expect(bySalesman.stage, '毛租字面量 9000.00').toBe(GROSS_RENT);
  });
});

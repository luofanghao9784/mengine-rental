import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import * as XLSX from 'xlsx';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encryptPii, hashPassword, hmacBlindIndex, maskPhone, toDecimal, toMoneyStr } from '@mengine/domain-rules';
import type { Prisma } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

function requireE2ESeedPassword(): string {
  const value = process.env.E2E_SEED_PASSWORD;
  if (!value) {
    throw new Error('E2E_SEED_PASSWORD must be set for qft-security-fixes.spec.ts');
  }
  return value;
}
const SEED_PASSWORD = requireE2ESeedPassword();

const CORE_SLICE_ALL_VISIBLE = {
  landlordFields: {
    landlordName: true,
    landlordPhone: true,
    purchasePrice: true,
    houseDeposit: true,
  },
  tenantFields: {
    tenantName: true,
    tenantPhone: true,
    leasePrice: true,
    tenantDeposit: true,
    assistantName: true,
  },
  creatorSelfBypass: false,
  salesmanSelfBypass: false,
  butlerSelfBypass: false,
};


function plusMoney(...values: unknown[]): string {
  let total = toDecimal(0);
  for (const value of values) {
    if (value == null || value === '') continue;
    total = total.plus(toDecimal(value as Parameters<typeof toDecimal>[0]));
  }
  return toMoneyStr(total);
}

function withDepositAmount<T>(bill: T, deposit?: unknown): T {
  if (bill == null) return bill;
  const source = bill as { receivableAmount?: unknown; debtAmount?: unknown };
  const dep = deposit as { receivableAmount?: unknown; debtAmount?: unknown } | null | undefined;
  const next = { ...(bill as object) } as T & { receivableAmount?: string; debtAmount?: string };
  if (source.receivableAmount != null) {
    next.receivableAmount = plusMoney(source.receivableAmount, dep?.receivableAmount);
  }
  if (source.debtAmount != null) {
    next.debtAmount = plusMoney(source.debtAmount, dep?.debtAmount ?? dep?.receivableAmount);
  }
  return next;
}

function withDepositStage<T>(stage: T, depositBill?: unknown): T {
  const source = stage as { depositAmount?: unknown; stageAmount?: unknown; netPayableOrReceivable?: unknown };
  const amount = (depositBill as { amount?: unknown } | null | undefined)?.amount;
  return {
    ...(stage as object),
    depositAmount: plusMoney(source.depositAmount, amount),
    stageAmount: plusMoney(source.stageAmount, amount),
    netPayableOrReceivable: plusMoney(source.netPayableOrReceivable, amount),
  } as T;
}

function findDepositBill(bills?: readonly { billTerm?: string | null; [key: string]: unknown }[] | null) {
  return bills?.find((bill) => bill.billTerm === '押金');
}

describe('QFT Security Fixes regression suite', () => {
  let app: NestFastifyApplication;
  let tenantPrisma: TenantPrismaService;
  let adminToken = '';
  let betaAdminToken = '';
  /** Agent with housing write but intentionally without focus_add_housing (isolated from m2 suite mutation). */
  let writeNoFocusToken = '';
  const createdHousingIds: string[] = [];
  const createdRoomIds: string[] = [];
  const createdMediaIds: string[] = [];
  const createdPositionIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdMemberIds: string[] = [];
  const createdReserveHousingIds: string[] = [];
  const createdApprovalIds: string[] = [];
  const createdMediaStoragePaths: string[] = [];
  let origContractGates: unknown = null;
  let origStoreXuhuiPrefix: string | null = null;

  async function req(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    opts?: { token?: string; body?: unknown; raw?: boolean; headers?: Record<string, string> },
  ) {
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
    if (opts?.raw) {
      return { status: res.statusCode, body: res.body, headers: res.headers };
    }
    const text = res.body;
    const json = text ? JSON.parse(text) : null;
    return { status: res.statusCode, json };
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
    adminToken = adminLogin.json.data.tokens.accessToken;

    const betaLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyBeta },
    });
    expect(betaLogin.status).toBe(200);
    betaAdminToken = betaLogin.json.data.tokens.accessToken;

    const noFocusStamp = Date.now().toString().slice(-6);
    const noFocusPos = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `QFT-NOFOCUS-${noFocusStamp}`,
        roleName: `无集中新增-${noFocusStamp}`,
        dataRange: 'COMPANY',
        viewHousingDataMode: 1,
        authCodes: ['lease:housing:view', 'lease:housing:write'],
        fieldMaskingConfig: {},
        corePermissions: {
          WHOLE: CORE_SLICE_ALL_VISIBLE,
          JOINT: CORE_SLICE_ALL_VISIBLE,
          CENTRALIZED: CORE_SLICE_ALL_VISIBLE,
        },
        visibleRangePolicy: {
          viewRefineDataMode: 1,
          primaryScopeMode: 'ALL',
          canSeeCityIds: [],
          canSeeStoreIds: [DEMO_IDS.storePudong],
          canSeeStoreGroupIds: [],
          canSeeOtherDepositStatus: true,
          canSeeOtherTreatCheckOut: true,
          canSeeOtherTreatBarter: true,
          canSeeOtherTreatSublease: true,
          canSeeRoomIsFreeze: true,
          otherStoreCityIds: [],
          otherStoreIds: [],
          otherStoreGroupIds: [],
          otherStoreNotRented: true,
          otherStoreOneselfDepositStatus: true,
          otherStoreOneselfAlreadyRented: true,
          otherStoreOneselfAlreadyRecv: true,
          otherStoreOtherTreatCheckOut: true,
          otherStoreOtherTreatBarter: true,
          otherStoreOtherTreatSublease: true,
          otherStoreRoomIsFreeze: true,
        },
      },
    });
    expect(noFocusPos.status).toBe(201);
    createdPositionIds.push(noFocusPos.json.data.id as string);
    const noFocusUserId = randomUUID();
    const noFocusMemberId = randomUUID();
    createdUserIds.push(noFocusUserId);
    createdMemberIds.push(noFocusMemberId);
    const noFocusUsername = `qft.nofocus.${noFocusStamp}@demo.local`;
    await tenantPrisma.runtime.userAccount.create({
      data: {
        id: noFocusUserId,
        username: noFocusUsername,
        realName: '无集中新增权限',
        phoneEncrypted: `enc-${noFocusUserId}`,
        phoneHash: `ph-${noFocusUserId}`,
        phoneMasked: '138****1111',
        passwordHash: hashPassword(SEED_PASSWORD),
        status: 'ACTIVE',
      },
    });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: noFocusMemberId,
          companyId: DEMO_IDS.companyAlpha,
          userId: noFocusUserId,
          displayName: '无集中新增权限',
          userNumber: `QFTNF${noFocusStamp}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: DEMO_IDS.storePudong,
          positionId: noFocusPos.json.data.id as string,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const noFocusLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: noFocusUsername, password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(noFocusLogin.status).toBe(200);
    writeNoFocusToken = noFocusLogin.json.data.tokens.accessToken as string;

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const gates = await tx.businessRuleConfig.findUnique({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: DEMO_IDS.companyAlpha,
            scopeType: 'COMPANY',
            scopeId: DEMO_IDS.companyAlpha,
            ruleDomain: 'AUDIT_GATE',
            ruleKey: 'contract_gates',
          },
        },
      });
      origContractGates = gates?.rulePayload ?? null;
      const xuhui = await tx.storeFront.findUnique({
        where: { id: DEMO_IDS.storeXuhui },
        select: { houseCodePrefix: true },
      });
      origStoreXuhuiPrefix = xuhui?.houseCodePrefix ?? null;
    });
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
    for (const id of createdMediaIds) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.roomMediaAsset.deleteMany({ where: { id } });
      });
    }
    for (const id of createdRoomIds) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.room.updateMany({ where: { id }, data: { deletedAt: new Date() } });
      });
    }
    for (const id of createdHousingIds) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.housing.updateMany({ where: { id }, data: { deletedAt: new Date() } });
      });
    }
    for (const id of createdReserveHousingIds) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.reserveHousing.deleteMany({ where: { id } });
      });
    }
    for (const id of createdApprovalIds) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.approvalInstance.deleteMany({ where: { id } });
      });
    }
    if (origContractGates != null) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.businessRuleConfig.updateMany({
          where: {
            companyId: DEMO_IDS.companyAlpha,
            ruleDomain: 'AUDIT_GATE',
            ruleKey: 'contract_gates',
          },
          data: { rulePayload: origContractGates as never },
        });
      });
    }
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.storeFront.update({
        where: { id: DEMO_IDS.storeXuhui },
        data: { houseCodePrefix: origStoreXuhuiPrefix },
      });
    });
    for (const relPath of createdMediaStoragePaths) {
      const workspaceRoot = path.resolve(__dirname, '../../..');
      const absPath = path.join(workspaceRoot, 'uploads', relPath);
      if (fs.existsSync(absPath)) {
        await fs.promises.unlink(absPath);
      }
    }
    await app?.close();
  });

  it('media: unauthenticated 401; signed URL 200; cross-tenant Bearer without sign is 404', async () => {
    const roomId = DEMO_IDS.roomAlphaWhole1;
    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const upload = await req('POST', `/api/v1/rooms/${roomId}/media`, {
      token: adminToken,
      body: {
        mediaCategory: 'PHOTO',
        spaceTag: '客厅',
        fileName: 'probe.png',
        mimeType: 'image/png',
        dataBase64: tinyPng,
      },
    });
    expect(upload.status).toBe(201);
    createdMediaIds.push(upload.json.data.id);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const asset = await tx.roomMediaAsset.findFirst({ where: { id: upload.json.data.id as string } });
      if (asset?.storagePath && !asset.storagePath.startsWith('demo-svg:')) {
        createdMediaStoragePaths.push(asset.storagePath);
      }
    });
    const signedUrl = upload.json.data.url as string;
    expect(signedUrl).toContain('mediaAccess=');
    const fileToken = upload.json.data.fileToken as string;

    const unauth = await req('GET', `/api/v1/media/files/${DEMO_IDS.companyAlpha}/${fileToken}`, { raw: true });
    expect(unauth.status).toBe(401);

    const viaSigned = await req('GET', signedUrl.replace(/^\/api\/v1/, '/api/v1'), { raw: true });
    expect(viaSigned.status).toBe(200);

    const crossTenant = await req('GET', `/api/v1/media/files/${DEMO_IDS.companyAlpha}/${fileToken}`, {
      token: betaAdminToken,
      raw: true,
    });
    expect(crossTenant.status).toBe(404);
  });

  it('FOCUS_ADD_HOUSING: register-project / register / POST housings / complete-centralized return 403 without permission', async () => {
    const stamp = Date.now().toString().slice(-6);
    const base = {
      storeId: DEMO_IDS.storePudong,
      communityId: DEMO_IDS.communityAlpha1,
      businessType: 'CENTRALIZED',
      trustType: 'LEASED_FROM_LANDLORD',
      houseCode: `QFT-FOCUS-${stamp}`,
      projectName: '权限测试集中项目',
      salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
    };

    const proj = await req('POST', '/api/v1/housings/register-project', { token: writeNoFocusToken, body: base });
    expect(proj.status).toBe(403);

    const reg = await req('POST', '/api/v1/housings/register', {
      token: writeNoFocusToken,
      body: {
        ...base,
        roomTypes: [{ roomTypeName: '大床房', pricingAmount: '3200.00', roomNumbers: ['F1'] }],
        landlordNature: 'PERSONAL',
        landlordPhone: '13800139001',
      },
    });
    expect(reg.status).toBe(403);

    const create = await req('POST', '/api/v1/housings', {
      token: writeNoFocusToken,
      body: {
        ...base,
        doorNumber: `D-${stamp}`,
        roomTypes: [{ roomTypeName: '大床房', pricingAmount: '3200.00', roomNumbers: ['F2'] }],
        landlordNature: 'PERSONAL',
        landlordPhone: '13800139002',
      },
    });
    expect(create.status).toBe(403);

    const saved = await req('POST', '/api/v1/housings/register-project', { token: adminToken, body: base });
    expect(saved.status).toBe(201);
    const housingId = saved.json.data.id as string;
    createdHousingIds.push(housingId);

    const complete = await req('POST', `/api/v1/housings/${housingId}/complete-centralized-registration`, {
      token: writeNoFocusToken,
      body: {
        roomTypes: [{ roomTypeName: '大床房', pricingAmount: '3200.00', roomNumbers: ['F3'] }],
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
        landlordNature: 'PERSONAL',
        landlordPhone: '13800139003',
      },
    });
    expect(complete.status).toBe(403);
  });

  it('rejects centralized expend-bill-preview with paymentMethod=-1', async () => {
    const res = await req('POST', '/api/v1/housings/expend-bill-preview', {
      token: adminToken,
      body: {
        businessType: 'CENTRALIZED',
        trustType: 'LEASED_FROM_LANDLORD',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '5000.00',
        depositMoney: '5000.00',
        paymentMethod: -1,
        irregularPayList: [
          {
            payCount: 1,
            startDate: '2027-01-01',
            endDate: '2027-06-30',
            dueDate: '2027-01-01',
            stageAmount: '30000.00',
          },
          {
            payCount: 2,
            startDate: '2027-07-01',
            endDate: '2027-12-31',
            dueDate: '2027-07-01',
            stageAmount: '30000.00',
          },
        ],
      },
    });
    expect(res.status).toBe(400);
  });

  it('landlord expend preview returns grossRentAmount and net stageAmount with concrete values', async () => {
    const res = await req('POST', '/api/v1/housings/expend-bill-preview', {
      token: adminToken,
      body: {
        trustType: 'LEASED_FROM_LANDLORD',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
      },
    });
    expect(res.status).toBe(200);
    const stage0Raw = res.json.data.stages[0];
    const stage0 = withDepositStage(stage0Raw, res.json.data.depositBill);
    expect(stage0.grossRentAmount).toBe('9000.00');
    expect(stage0.depositAmount).toBe('3000.00');
    expect(stage0.stageAmount).toBe('12000.00');
    expect(stage0.netPayableOrReceivable).toBe('12000.00');
    expect(stage0Raw.depositAmount).toBe('0.00');
    expect(stage0Raw.stageAmount).toBe('9000.00');
    expect(stage0Raw.netPayableOrReceivable).toBe('9000.00');
    expect(res.json.data.depositBill).toMatchObject({ name: '缴纳押金', amount: '3000.00' });
  });

  it('landlord expend preview period-1 stageAmount follows net payable after repair deduction', async () => {
    const res = await req('POST', '/api/v1/housings/expend-bill-preview', {
      token: adminToken,
      body: {
        trustType: 'LEASED_FROM_LANDLORD',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
        extendType: 3,
        extendRepairAmount: '500.00',
      },
    });
    expect(res.status).toBe(200);
    const stage0Raw = res.json.data.stages[0];
    const stage0 = withDepositStage(stage0Raw, res.json.data.depositBill);
    expect(stage0.grossRentAmount).toBe('9000.00');
    expect(stage0.stageAmount).toBe('11500.00');
    expect(stage0.netPayableOrReceivable).toBe('11500.00');
    expect(stage0Raw.stageAmount).toBe('8500.00');
    expect(stage0Raw.netPayableOrReceivable).toBe('8500.00');
    expect(res.json.data.depositBill).toMatchObject({ name: '缴纳押金', amount: '3000.00' });
  });

  it('registration with repair deduction: bill net 8500 and rent stage 9000 are separate', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-RPR-${stamp}`,
        doorNumber: `RPR-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '维修扣减房东',
        landlordPhone: '13800139570',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
        extendType: 3,
        extendRepairAmount: '500.00',
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    createdHousingIds.push(housingId);

    const detail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(detail.status).toBe(200);
    const stage1 = detail.json.data.landlordContract.rentStages.find(
      (s: { payCount: number }) => s.payCount === 1,
    );
    const period1Bill = detail.json.data.landlordContract.bills.find(
      (b: { billTerm: string }) => b.billTerm === '第1期',
    );
    const depositBill = findDepositBill(detail.json.data.landlordContract.bills);
    const bill1 = withDepositAmount(period1Bill, depositBill);
    expect(stage1).toBeTruthy();
    expect(bill1).toBeTruthy();
    expect(bill1.receivableAmount).toBe('11500.00');
    expect(period1Bill.receivableAmount).toBe('8500.00');
    expect(depositBill?.receivableAmount).toBe('3000.00');
    expect(stage1.stageAmount).toBe('9000.00');
    expect(stage1.stageAmount).not.toBe(bill1.receivableAmount);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
        select: { id: true },
      });
      const storedStage = await tx.contractRentStage.findFirst({
        where: { contractId: lc!.id, payCount: 1 },
      });
      const storedPeriod1Bill = await tx.financeBill.findFirst({
        where: { contractId: lc!.id, billTerm: '第1期', deletedAt: null, billStatus: { not: 'CANCELLED' } },
      });
      const storedDepositBill = await tx.financeBill.findFirst({
        where: { contractId: lc!.id, billTerm: '押金', deletedAt: null, billStatus: { not: 'CANCELLED' } },
      });
      const storedBill = withDepositAmount(storedPeriod1Bill, storedDepositBill);
      expect(toMoneyStr(storedStage!.stageAmount)).toBe('9000.00');
      expect(toMoneyStr(storedBill!.receivableAmount)).toBe('11500.00');
      expect(toMoneyStr(storedPeriod1Bill!.receivableAmount)).toBe('8500.00');
    });
  });

  it('legacy disordered irregularPayConfig net-only remakes period bills 18000 and 18000（押金单列）', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-LEG-${stamp}`,
        doorNumber: `LEG-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '旧配置乱序',
        landlordPhone: '13800139580',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: -1,
        irregularPayList: [
          {
            payCount: 1,
            startDate: '2027-01-01',
            endDate: '2027-06-30',
            dueDate: '2027-01-01',
            stageAmount: '18000.00',
          },
          {
            payCount: 2,
            startDate: '2027-07-01',
            endDate: '2027-12-31',
            dueDate: '2027-07-01',
            stageAmount: '18000.00',
          },
        ],
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    createdHousingIds.push(housingId);

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
        select: { id: true },
      });
      expect(lc).toBeTruthy();
      await tx.contractTreaty.update({
        where: { id: lc!.id },
        data: {
          irregularPayConfig: [
            {
              payCount: '2',
              startDate: '2027-07-01',
              endDate: '2027-12-31',
              netPayableOrReceivable: '18000.00',
            },
            {
              payCount: 1,
              startDate: '2027-01-01',
              endDate: '2027-06-30',
              netPayableOrReceivable: '21000.00',
            },
          ] as Prisma.InputJsonValue,
        },
      });
      await tx.financeBill.deleteMany({ where: { housingId, tradeDirection: 'PAYABLE' } });
      await tx.contractRentStage.deleteMany({ where: { contractId: lc!.id } });
    });

    const detail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(detail.status).toBe(200);
    const remake = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: detail.json.data.version,
        needRemakeBill: true,
        paymentMethod: -1,
        joePrice: '3000.00',
        depositMoney: '3000.00',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
      },
    });
    expect(remake.status).toBe(200);

    const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(after.status).toBe(200);
    const bills = after.json.data.landlordContract.bills as Array<{
      billTerm: string;
      receivableAmount: string;
    }>;
    const period1Bill = bills.find((b) => b.billTerm === '第1期');
    const depositBill = findDepositBill(bills);
    const b1 = withDepositAmount(period1Bill, depositBill);
    const b2 = bills.find((b) => b.billTerm === '第2期');
    expect(b1).toBeTruthy();
    expect(b2).toBeTruthy();
    expect(b1!.receivableAmount).toBe('21000.00');
    expect(period1Bill!.receivableAmount).toBe('18000.00');
    expect(depositBill?.receivableAmount).toBe('3000.00');
    expect(b2!.receivableAmount).toBe('18000.00');
  });

  it('legacy irregular net-only with dueDates and contract repair 500 remakes bill 8500 and rent 9000', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-LRP-${stamp}`,
        doorNumber: `LRP-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '旧净额维修',
        landlordPhone: '13800139581',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: -1,
        extendType: 3,
        extendRepairAmount: '500.00',
        irregularPayList: [
          {
            payCount: 1,
            startDate: '2027-01-01',
            endDate: '2027-06-30',
            dueDate: '2027-01-01',
            stageAmount: '9000.00',
          },
          {
            payCount: 2,
            startDate: '2027-07-01',
            endDate: '2027-12-31',
            dueDate: '2027-07-01',
            stageAmount: '9000.00',
          },
        ],
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    createdHousingIds.push(housingId);

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
        select: { id: true },
      });
      expect(lc).toBeTruthy();
      await tx.contractTreaty.update({
        where: { id: lc!.id },
        data: {
          irregularPayConfig: [
            {
              payCount: 1,
              startDate: '2027-01-01',
              endDate: '2027-06-30',
              dueDate: '2027-01-01',
              netPayableOrReceivable: '11500.00',
            },
            {
              payCount: 2,
              startDate: '2027-07-01',
              endDate: '2027-12-31',
              dueDate: '2027-07-01',
              stageAmount: '9000.00',
            },
          ] as Prisma.InputJsonValue,
        },
      });
      await tx.financeBill.deleteMany({ where: { housingId, tradeDirection: 'PAYABLE' } });
      await tx.contractRentStage.deleteMany({ where: { contractId: lc!.id } });
    });

    const detail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const remake = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: detail.json.data.version,
        needRemakeBill: true,
        paymentMethod: -1,
        depositMoney: '3000.00',
        extendType: 3,
        extendRepairAmount: '500.00',
      },
    });
    expect(remake.status).toBe(200);

    const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const stage1 = after.json.data.landlordContract.rentStages.find(
      (s: { payCount: number }) => s.payCount === 1,
    );
    const period1Bill = after.json.data.landlordContract.bills.find(
      (b: { billTerm: string }) => b.billTerm === '第1期',
    );
    const depositBill = findDepositBill(after.json.data.landlordContract.bills);
    const bill1 = withDepositAmount(period1Bill, depositBill);
    expect(stage1?.stageAmount).toBe('9000.00');
    expect(bill1?.receivableAmount).toBe('11500.00');
    expect(period1Bill?.receivableAmount).toBe('8500.00');
    expect(depositBill?.receivableAmount).toBe('3000.00');
  });

  it('legacy net back-calc keeps stored repair 500 when remake changes repair to 800', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-R800-${stamp}`,
        doorNumber: `R800-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '改维修回推',
        landlordPhone: '13800139586',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: -1,
        extendType: 3,
        extendRepairAmount: '500.00',
        irregularPayList: [
          {
            payCount: 1,
            startDate: '2027-01-01',
            endDate: '2027-06-30',
            dueDate: '2027-01-01',
            stageAmount: '9000.00',
          },
          {
            payCount: 2,
            startDate: '2027-07-01',
            endDate: '2027-12-31',
            dueDate: '2027-07-01',
            stageAmount: '9000.00',
          },
        ],
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    createdHousingIds.push(housingId);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
        select: { id: true },
      });
      expect(lc).toBeTruthy();
      await tx.contractTreaty.update({
        where: { id: lc!.id },
        data: {
          irregularPayConfig: [
            {
              payCount: 1,
              startDate: '2027-01-01',
              endDate: '2027-06-30',
              dueDate: '2027-01-01',
              netPayableOrReceivable: '11500.00',
            },
            {
              payCount: 2,
              startDate: '2027-07-01',
              endDate: '2027-12-31',
              dueDate: '2027-07-01',
              stageAmount: '9000.00',
            },
          ] as Prisma.InputJsonValue,
        },
      });
      await tx.financeBill.deleteMany({ where: { housingId, tradeDirection: 'PAYABLE' } });
      await tx.contractRentStage.deleteMany({ where: { contractId: lc!.id } });
    });
    const detail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const remake = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: detail.json.data.version,
        needRemakeBill: true,
        paymentMethod: -1,
        extendType: 3,
        extendRepairAmount: '800.00',
      },
    });
    expect(remake.status).toBe(200);
    const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const stage1 = after.json.data.landlordContract.rentStages.find((s: { payCount: number }) => s.payCount === 1);
    const period1Bill = after.json.data.landlordContract.bills.find((b: { billTerm: string }) => b.billTerm === '第1期');
    const depositBill = findDepositBill(after.json.data.landlordContract.bills);
    const bill1 = withDepositAmount(period1Bill, depositBill);
    expect(stage1?.stageAmount).toBe('9000.00');
    expect(bill1?.receivableAmount).toBe('11200.00');
    expect(period1Bill?.receivableAmount).toBe('8200.00');
    expect(depositBill?.receivableAmount).toBe('3000.00');
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
        select: { id: true },
      });
      const storedStage = await tx.contractRentStage.findFirst({ where: { contractId: lc!.id, payCount: 1 } });
      const storedPeriod1Bill = await tx.financeBill.findFirst({
        where: { contractId: lc!.id, billTerm: '第1期', deletedAt: null, billStatus: { not: 'CANCELLED' } },
      });
      const storedDepositBill = await tx.financeBill.findFirst({
        where: { contractId: lc!.id, billTerm: '押金', deletedAt: null, billStatus: { not: 'CANCELLED' } },
      });
      const storedBill = withDepositAmount(storedPeriod1Bill, storedDepositBill);
      expect(toMoneyStr(storedStage!.stageAmount)).toBe('9000.00');
      expect(toMoneyStr(storedBill!.receivableAmount)).toBe('11200.00');
      expect(toMoneyStr(storedPeriod1Bill!.receivableAmount)).toBe('8200.00');
    });
  });

  it('save-only repair 800 freezes legacy net 11500 before a later remake bills 8200（押金单列）', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-SVR-${stamp}`,
        doorNumber: `SVR-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '仅保存改维修',
        landlordPhone: '13800139593',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: -1,
        extendType: 3,
        extendRepairAmount: '500.00',
        irregularPayList: [
          {
            payCount: 1,
            startDate: '2027-01-01',
            endDate: '2027-06-30',
            dueDate: '2027-01-01',
            stageAmount: '9000.00',
          },
          {
            payCount: 2,
            startDate: '2027-07-01',
            endDate: '2027-12-31',
            dueDate: '2027-07-01',
            stageAmount: '9000.00',
          },
        ],
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    createdHousingIds.push(housingId);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
      });
      expect(lc).toBeTruthy();
      const extras =
        lc!.contractExtrasJson && typeof lc!.contractExtrasJson === 'object' && !Array.isArray(lc!.contractExtrasJson)
          ? { ...(lc!.contractExtrasJson as Record<string, unknown>) }
          : {};
      delete extras.rentStageAmountKind;
      await tx.contractTreaty.update({
        where: { id: lc!.id },
        data: {
          contractExtrasJson: extras as Prisma.InputJsonValue,
          irregularPayConfig: [
            {
              payCount: 1,
              startDate: '2027-01-01',
              endDate: '2027-06-30',
              dueDate: '2027-01-01',
              netPayableOrReceivable: '11500.00',
            },
            {
              payCount: 2,
              startDate: '2027-07-01',
              endDate: '2027-12-31',
              dueDate: '2027-07-01',
              stageAmount: '9000.00',
            },
          ] as Prisma.InputJsonValue,
        },
      });
      await tx.financeBill.deleteMany({ where: { housingId, tradeDirection: 'PAYABLE' } });
      await tx.contractRentStage.deleteMany({ where: { contractId: lc!.id } });
    });
    const beforeSave = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const saveOnly = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: beforeSave.json.data.version,
        needRemakeBill: false,
        extendType: 3,
        extendRepairAmount: '800.00',
      },
    });
    expect(saveOnly.status).toBe(200);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
      });
      expect(lc!.repairPlanAmount).toBeTruthy();
      expect(toMoneyStr(lc!.repairPlanAmount!)).toBe('800.00');
      const extras = lc!.contractExtrasJson as Record<string, unknown>;
      expect(extras.rentStageAmountKind).toBe('GROSS');
      const rows = lc!.irregularPayConfig as Array<{ payCount: number; stageAmount?: string }>;
      expect(rows.find((row) => row.payCount === 1)?.stageAmount).toBe('9000.00');
    });
    const afterSave = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const remake = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: { version: afterSave.json.data.version, needRemakeBill: true, paymentMethod: -1 },
    });
    expect(remake.status).toBe(200);
    const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const stage1 = after.json.data.landlordContract.rentStages.find((s: { payCount: number }) => s.payCount === 1);
    const period1Bill = after.json.data.landlordContract.bills.find((b: { billTerm: string }) => b.billTerm === '第1期');
    const depositBill = findDepositBill(after.json.data.landlordContract.bills);
    const bill1 = withDepositAmount(period1Bill, depositBill);
    expect(stage1?.stageAmount).toBe('9000.00');
    expect(bill1?.receivableAmount).toBe('11200.00');
    expect(period1Bill?.receivableAmount).toBe('8200.00');
    expect(depositBill?.receivableAmount).toBe('3000.00');
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
        select: { id: true },
      });
      const storedStage = await tx.contractRentStage.findFirst({ where: { contractId: lc!.id, payCount: 1 } });
      const storedPeriod1Bill = await tx.financeBill.findFirst({
        where: { contractId: lc!.id, billTerm: '第1期', deletedAt: null, billStatus: { not: 'CANCELLED' } },
      });
      const storedDepositBill = await tx.financeBill.findFirst({
        where: { contractId: lc!.id, billTerm: '押金', deletedAt: null, billStatus: { not: 'CANCELLED' } },
      });
      const storedBill = withDepositAmount(storedPeriod1Bill, storedDepositBill);
      expect(toMoneyStr(storedStage!.stageAmount)).toBe('9000.00');
      expect(toMoneyStr(storedBill!.receivableAmount)).toBe('11200.00');
      expect(toMoneyStr(storedPeriod1Bill!.receivableAmount)).toBe('8200.00');
    });
  });

  it('save-only deposit 4000 freezes a legacy net that has no row deposit before remake', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-SVD-${stamp}`,
        doorNumber: `SVD-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '仅保存改押金',
        landlordPhone: '13800139594',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: -1,
        irregularPayList: [
          {
            payCount: 1,
            startDate: '2027-01-01',
            endDate: '2027-06-30',
            dueDate: '2027-01-01',
            stageAmount: '18000.00',
          },
          {
            payCount: 2,
            startDate: '2027-07-01',
            endDate: '2027-12-31',
            dueDate: '2027-07-01',
            stageAmount: '18000.00',
          },
        ],
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    createdHousingIds.push(housingId);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
      });
      expect(lc).toBeTruthy();
      const extras =
        lc!.contractExtrasJson && typeof lc!.contractExtrasJson === 'object' && !Array.isArray(lc!.contractExtrasJson)
          ? { ...(lc!.contractExtrasJson as Record<string, unknown>) }
          : {};
      delete extras.rentStageAmountKind;
      await tx.contractTreaty.update({
        where: { id: lc!.id },
        data: {
          contractExtrasJson: extras as Prisma.InputJsonValue,
          irregularPayConfig: [
            {
              payCount: 1,
              startDate: '2027-01-01',
              endDate: '2027-06-30',
              dueDate: '2027-01-01',
              netPayableOrReceivable: '21000.00',
            },
            {
              payCount: 2,
              startDate: '2027-07-01',
              endDate: '2027-12-31',
              dueDate: '2027-07-01',
              netPayableOrReceivable: '18000.00',
            },
          ] as Prisma.InputJsonValue,
        },
      });
      await tx.financeBill.deleteMany({ where: { housingId, tradeDirection: 'PAYABLE' } });
      await tx.contractRentStage.deleteMany({ where: { contractId: lc!.id } });
    });
    const beforeSave = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const saveOnly = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: beforeSave.json.data.version,
        needRemakeBill: false,
        depositMoney: '4000.00',
      },
    });
    expect(saveOnly.status).toBe(200);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
      });
      expect(toMoneyStr(lc!.depositMoney)).toBe('4000.00');
      const rows = lc!.irregularPayConfig as Array<{ payCount: number; stageAmount?: string; depositAmount?: string }>;
      const period1 = rows.find((row) => row.payCount === 1);
      expect(period1?.depositAmount).toBeUndefined();
      expect(period1?.stageAmount).toBe('18000.00');
    });
    const afterSave = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const remake = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: { version: afterSave.json.data.version, needRemakeBill: true, paymentMethod: -1 },
    });
    expect(remake.status).toBe(200);
    const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const stage1 = after.json.data.landlordContract.rentStages.find((s: { payCount: number }) => s.payCount === 1);
    const period1Bill = after.json.data.landlordContract.bills.find((b: { billTerm: string }) => b.billTerm === '第1期');
    const depositBill = findDepositBill(after.json.data.landlordContract.bills);
    const bill1 = withDepositAmount(period1Bill, depositBill);
    expect(stage1?.stageAmount).toBe('18000.00');
    expect(bill1?.receivableAmount).toBe('22000.00');
    expect(period1Bill?.receivableAmount).toBe('18000.00');
    expect(depositBill?.receivableAmount).toBe('4000.00');
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
        select: { id: true },
      });
      const storedStage = await tx.contractRentStage.findFirst({ where: { contractId: lc!.id, payCount: 1 } });
      const storedPeriod1Bill = await tx.financeBill.findFirst({
        where: { contractId: lc!.id, billTerm: '第1期', deletedAt: null, billStatus: { not: 'CANCELLED' } },
      });
      const storedDepositBill = await tx.financeBill.findFirst({
        where: { contractId: lc!.id, billTerm: '押金', deletedAt: null, billStatus: { not: 'CANCELLED' } },
      });
      const storedBill = withDepositAmount(storedPeriod1Bill, storedDepositBill);
      expect(toMoneyStr(storedStage!.stageAmount)).toBe('18000.00');
      expect(toMoneyStr(storedBill!.receivableAmount)).toBe('22000.00');
      expect(toMoneyStr(storedPeriod1Bill!.receivableAmount)).toBe('18000.00');
    });
  });

  it('string costMethod 1 is applied on both inverse and forward so remake stays 9000（押金单列）', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-CM-${stamp}`,
        doorNumber: `CM-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '费用方式字符串',
        landlordPhone: '13800139595',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: -1,
        irregularPayList: [
          {
            payCount: 1,
            startDate: '2027-01-01',
            endDate: '2027-06-30',
            dueDate: '2027-01-01',
            stageAmount: '9000.00',
          },
          {
            payCount: 2,
            startDate: '2027-07-01',
            endDate: '2027-12-31',
            dueDate: '2027-07-01',
            stageAmount: '9000.00',
          },
        ],
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    createdHousingIds.push(housingId);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
        select: { id: true },
      });
      expect(lc).toBeTruthy();
      await tx.contractTreaty.update({
        where: { id: lc!.id },
        data: {
          withdrawTermsSnapshot: [
            { costName: '首期扣款', costMethod: '1', costMoney: '200.00' },
          ] as unknown as Prisma.InputJsonValue,
          irregularPayConfig: [
            {
              payCount: 1,
              startDate: '2027-01-01',
              endDate: '2027-06-30',
              dueDate: '2027-01-01',
              netPayableOrReceivable: '12000.00',
            },
            {
              payCount: 2,
              startDate: '2027-07-01',
              endDate: '2027-12-31',
              dueDate: '2027-07-01',
              netPayableOrReceivable: '9000.00',
            },
          ] as Prisma.InputJsonValue,
        },
      });
      await tx.financeBill.deleteMany({ where: { housingId, tradeDirection: 'PAYABLE' } });
      await tx.contractRentStage.deleteMany({ where: { contractId: lc!.id } });
    });
    const detail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const remake = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: { version: detail.json.data.version, needRemakeBill: true, paymentMethod: -1 },
    });
    expect(remake.status).toBe(200);
    const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const stage1 = after.json.data.landlordContract.rentStages.find((s: { payCount: number }) => s.payCount === 1);
    const period1Bill = after.json.data.landlordContract.bills.find((b: { billTerm: string }) => b.billTerm === '第1期');
    const depositBill = findDepositBill(after.json.data.landlordContract.bills);
    const bill1 = withDepositAmount(period1Bill, depositBill);
    expect(stage1?.stageAmount).toBe('9200.00');
    expect(bill1?.receivableAmount).toBe('12000.00');
    expect(period1Bill?.receivableAmount).toBe('9000.00');
    expect(depositBill?.receivableAmount).toBe('3000.00');
  });

  it('annual repair with pre-free round-trips legacy nets to 9000 and 8500', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-ANN-${stamp}`,
        doorNumber: `ANN-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '按年维修回推',
        landlordPhone: '13800139587',
        hostingStartTime: '2026-01-01',
        hostingEndTime: '2028-06-30',
        joePrice: '3000.00',
        depositMoney: '0.00',
        paymentMethod: -1,
        freeRentType: 4,
        externalPreFreeRentDays: 200,
        extendType: 5,
        extendRepairAmount: '500.00',
        irregularPayList: [
          {
            payCount: 1,
            startDate: '2026-01-01',
            endDate: '2027-06-30',
            dueDate: '2026-01-01',
            stageAmount: '9500.00',
          },
          {
            payCount: 2,
            startDate: '2027-07-01',
            endDate: '2028-06-30',
            dueDate: '2027-07-01',
            stageAmount: '9500.00',
          },
        ],
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    createdHousingIds.push(housingId);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
        select: { id: true },
      });
      expect(lc).toBeTruthy();
      await tx.contractTreaty.update({
        where: { id: lc!.id },
        data: {
          irregularPayConfig: [
            {
              payCount: 1,
              startDate: '2026-01-01',
              endDate: '2027-06-30',
              dueDate: '2026-01-01',
              netPayableOrReceivable: '9000.00',
            },
            {
              payCount: 2,
              startDate: '2027-07-01',
              endDate: '2028-06-30',
              dueDate: '2027-07-01',
              netPayableOrReceivable: '8500.00',
            },
          ] as Prisma.InputJsonValue,
        },
      });
      await tx.financeBill.deleteMany({ where: { housingId, tradeDirection: 'PAYABLE' } });
      await tx.contractRentStage.deleteMany({ where: { contractId: lc!.id } });
    });
    const detail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const remake = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: { version: detail.json.data.version, needRemakeBill: true, paymentMethod: -1 },
    });
    expect(remake.status).toBe(200);
    const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const bills = after.json.data.landlordContract.bills as Array<{ billTerm: string; receivableAmount: string }>;
    const stages = after.json.data.landlordContract.rentStages as Array<{ payCount: number; stageAmount: string }>;
    expect(bills.find((b) => b.billTerm === '第1期')?.receivableAmount).toBe('9000.00');
    expect(bills.find((b) => b.billTerm === '第2期')?.receivableAmount).toBe('8500.00');
    expect(stages.find((s) => s.payCount === 1)?.stageAmount).toBe('9500.00');
    expect(stages.find((s) => s.payCount === 2)?.stageAmount).toBe('9500.00');
  });

  it('legacy net back-calc restores period-1 withdraw 200 so remake payable stays 8800（押金单列）', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-WD-${stamp}`,
        doorNumber: `WD-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '加扣回推',
        landlordPhone: '13800139588',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: -1,
        withdraw: [{ costName: '首期扣款', costMethod: 1, costMoney: '200.00' }],
        irregularPayList: [
          {
            payCount: 1,
            startDate: '2027-01-01',
            endDate: '2027-06-30',
            dueDate: '2027-01-01',
            stageAmount: '9000.00',
          },
          {
            payCount: 2,
            startDate: '2027-07-01',
            endDate: '2027-12-31',
            dueDate: '2027-07-01',
            stageAmount: '9000.00',
          },
        ],
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    createdHousingIds.push(housingId);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
        select: { id: true },
      });
      expect(lc).toBeTruthy();
      await tx.contractTreaty.update({
        where: { id: lc!.id },
        data: {
          irregularPayConfig: [
            {
              payCount: 1,
              startDate: '2027-01-01',
              endDate: '2027-06-30',
              dueDate: '2027-01-01',
              netPayableOrReceivable: '11800.00',
            },
            {
              payCount: 2,
              startDate: '2027-07-01',
              endDate: '2027-12-31',
              dueDate: '2027-07-01',
              netPayableOrReceivable: '9000.00',
            },
          ] as Prisma.InputJsonValue,
        },
      });
      await tx.financeBill.deleteMany({ where: { housingId, tradeDirection: 'PAYABLE' } });
      await tx.contractRentStage.deleteMany({ where: { contractId: lc!.id } });
    });
    const detail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const remake = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: { version: detail.json.data.version, needRemakeBill: true, paymentMethod: -1 },
    });
    expect(remake.status).toBe(200);
    const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const period1Bill = after.json.data.landlordContract.bills.find((b: { billTerm: string }) => b.billTerm === '第1期');
    const depositBill = findDepositBill(after.json.data.landlordContract.bills);
    const bill1 = withDepositAmount(period1Bill, depositBill);
    const stage1 = after.json.data.landlordContract.rentStages.find((s: { payCount: number }) => s.payCount === 1);
    expect(stage1?.stageAmount).toBe('9000.00');
    expect(bill1?.receivableAmount).toBe('11800.00');
    expect(period1Bill?.receivableAmount).toBe('8800.00');
    expect(depositBill?.receivableAmount).toBe('3000.00');
  });

  it('landlord detail and contract page keep gross 9000 when period-1 deduction cancels deposit', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-CAN-${stamp}`,
        doorNumber: `CAN-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '扣款抵押金',
        landlordPhone: '13800139589',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-03-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
        withdraw: [{ costName: '首期扣款', costMethod: 1, costMoney: '3000.00' }],
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    createdHousingIds.push(housingId);
    const stored = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
        select: { id: true },
      });
      const stage = await tx.contractRentStage.findFirst({ where: { contractId: lc!.id, payCount: 1 } });
      const bill = await tx.financeBill.findFirst({
        where: { contractId: lc!.id, billTerm: '第1期', deletedAt: null },
      });
      const deposit = await tx.financeBill.findFirst({
        where: { contractId: lc!.id, billTerm: '押金', deletedAt: null },
      });
      return {
        contractId: lc!.id,
        stageAmount: toMoneyStr(stage!.stageAmount),
        billAmount: plusMoney(bill!.receivableAmount, deposit?.receivableAmount),
        period1BillAmount: toMoneyStr(bill!.receivableAmount),
      };
    });
    expect(stored.stageAmount).toBe('9000.00');
    expect(stored.billAmount).toBe('9000.00');
    expect(stored.period1BillAmount).toBe('6000.00');
    const detail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(detail.status).toBe(200);
    const stage1 = detail.json.data.landlordContract.rentStages.find((s: { payCount: number }) => s.payCount === 1);
    expect(stage1?.stageAmount).toBe('9000.00');
    const contract = await req('GET', `/api/v1/contracts/${stored.contractId}`, { token: adminToken });
    expect(contract.status).toBe(200);
    const contractStage = contract.json.data.rentStages.find((s: { payCount: number }) => s.payCount === 1);
    expect(contractStage?.stageAmount).toBe('9000.00');
  });

  it('unmarked legacy stageAmount 11500 displays gross 9000 on landlord-detail and contract page', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-LEGACY-DISP-${stamp}`,
        doorNumber: `LD-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '旧分期展示',
        landlordPhone: '13800139590',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
        extendType: 3,
        extendRepairAmount: '500.00',
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    createdHousingIds.push(housingId);
    const contractId = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
      });
      expect(lc).toBeTruthy();
      const extras =
        lc!.contractExtrasJson && typeof lc!.contractExtrasJson === 'object' && !Array.isArray(lc!.contractExtrasJson)
          ? { ...(lc!.contractExtrasJson as Record<string, unknown>) }
          : {};
      delete extras.rentStageAmountKind;
      await tx.contractTreaty.update({
        where: { id: lc!.id },
        data: { contractExtrasJson: extras as Prisma.InputJsonValue },
      });
      await tx.contractRentStage.updateMany({
        where: { contractId: lc!.id, payCount: 1 },
        data: { stageAmount: '11500.00' },
      });
      // 旧数据形态（4.2a 之前）：押金并入第 1 期账单（第 1 期含 121/deposit 明细），没有独立押金单。
      const depositBill = await tx.financeBill.findFirst({
        where: { companyId: DEMO_IDS.companyAlpha, contractId: lc!.id, billTerm: '押金', deletedAt: null },
      });
      if (depositBill) {
        await tx.financeBill.updateMany({
          where: { companyId: DEMO_IDS.companyAlpha, contractId: lc!.id, billTerm: '第1期', deletedAt: null },
          data: {
            receivableAmount: { increment: depositBill.receivableAmount },
            debtAmount: { increment: depositBill.receivableAmount },
          },
        });
        await tx.financeBill.update({ where: { id: depositBill.id }, data: { deletedAt: new Date() } });
      }
      return lc!.id;
    });
    const detail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(detail.status).toBe(200);
    const stage1 = detail.json.data.landlordContract.rentStages.find((s: { payCount: number }) => s.payCount === 1);
    expect(stage1?.stageAmount).toBe('9000.00');
    const contract = await req('GET', `/api/v1/contracts/${contractId}`, { token: adminToken });
    expect(contract.status).toBe(200);
    const contractStage = contract.json.data.rentStages.find((s: { payCount: number }) => s.payCount === 1);
    expect(contractStage?.stageAmount).toBe('9000.00');
    const stillNet = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const stage = await tx.contractRentStage.findFirst({ where: { contractId, payCount: 1 } });
      return toMoneyStr(stage!.stageAmount);
    });
    expect(stillNet).toBe('11500.00');
  });

  it('legacy irregular net-only remake ignores contract deposit in bill net when deposit changes', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-DEP-${stamp}`,
        doorNumber: `DEP-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '旧押金回推',
        landlordPhone: '13800139582',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: -1,
        irregularPayList: [
          {
            payCount: 1,
            startDate: '2027-01-01',
            endDate: '2027-06-30',
            dueDate: '2027-01-01',
            stageAmount: '18000.00',
          },
          {
            payCount: 2,
            startDate: '2027-07-01',
            endDate: '2027-12-31',
            dueDate: '2027-07-01',
            stageAmount: '18000.00',
          },
        ],
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    createdHousingIds.push(housingId);

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
        select: { id: true },
      });
      expect(lc).toBeTruthy();
      await tx.contractTreaty.update({
        where: { id: lc!.id },
        data: {
          irregularPayConfig: [
            {
              payCount: 1,
              startDate: '2027-01-01',
              endDate: '2027-06-30',
              dueDate: '2027-01-01',
              depositAmount: '3000.00',
              netPayableOrReceivable: '21000.00',
            },
            {
              payCount: 2,
              startDate: '2027-07-01',
              endDate: '2027-12-31',
              dueDate: '2027-07-01',
              netPayableOrReceivable: '18000.00',
            },
          ] as Prisma.InputJsonValue,
        },
      });
      await tx.financeBill.deleteMany({ where: { housingId, tradeDirection: 'PAYABLE' } });
      await tx.contractRentStage.deleteMany({ where: { contractId: lc!.id } });
    });

    const detail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const remake = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: detail.json.data.version,
        needRemakeBill: true,
        paymentMethod: -1,
        depositMoney: '4000.00',
        joePrice: '3000.00',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
      },
    });
    expect(remake.status).toBe(200);

    const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const stage1 = after.json.data.landlordContract.rentStages.find(
      (s: { payCount: number }) => s.payCount === 1,
    );
    const period1Bill = after.json.data.landlordContract.bills.find(
      (b: { billTerm: string }) => b.billTerm === '第1期',
    );
    const depositBill = findDepositBill(after.json.data.landlordContract.bills);
    const bill1 = withDepositAmount(period1Bill, depositBill);
    expect(stage1?.stageAmount).toBe('18000.00');
    expect(bill1?.receivableAmount).toBe('22000.00');
    expect(period1Bill?.receivableAmount).toBe('18000.00');
    expect(depositBill?.receivableAmount).toBe('4000.00');
  });

  it('legacy irregular net-only with complete dueDates normalizes without 400 on remake', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-DD-${stamp}`,
        doorNumber: `DD-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '日期齐全旧净额',
        landlordPhone: '13800139583',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: -1,
        irregularPayList: [
          {
            payCount: 1,
            startDate: '2027-01-01',
            endDate: '2027-06-30',
            dueDate: '2027-01-01',
            stageAmount: '18000.00',
          },
          {
            payCount: 2,
            startDate: '2027-07-01',
            endDate: '2027-12-31',
            dueDate: '2027-07-01',
            stageAmount: '18000.00',
          },
        ],
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    createdHousingIds.push(housingId);

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
        select: { id: true },
      });
      expect(lc).toBeTruthy();
      await tx.contractTreaty.update({
        where: { id: lc!.id },
        data: {
          irregularPayConfig: [
            {
              payCount: 1,
              startDate: '2027-01-01',
              endDate: '2027-06-30',
              dueDate: '2027-01-05',
              netPayableOrReceivable: '21000.00',
            },
            {
              payCount: 2,
              startDate: '2027-07-01',
              endDate: '2027-12-31',
              dueDate: '2027-07-05',
              netPayableOrReceivable: '18000.00',
            },
          ] as Prisma.InputJsonValue,
        },
      });
      await tx.financeBill.deleteMany({ where: { housingId, tradeDirection: 'PAYABLE' } });
      await tx.contractRentStage.deleteMany({ where: { contractId: lc!.id } });
    });

    const detail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const remake = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: { version: detail.json.data.version, needRemakeBill: true, paymentMethod: -1 },
    });
    expect(remake.status).toBe(200);
    const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(after.json.data.landlordContract.rentStages.length).toBe(2);
    const allLandlordBills = after.json.data.landlordContract.bills as Array<{ billTerm: string; receivableAmount: string }>;
    after.json.data.landlordContract.bills = allLandlordBills.filter((b) => b.billTerm !== '押金');
    expect(after.json.data.landlordContract.bills.length).toBe(2);
    expect(allLandlordBills.length).toBe(3);
    const stage1 = after.json.data.landlordContract.rentStages.find(
      (s: { payCount: number }) => s.payCount === 1,
    );
    const stage2 = after.json.data.landlordContract.rentStages.find(
      (s: { payCount: number }) => s.payCount === 2,
    );
    const period1Bill = after.json.data.landlordContract.bills.find((b: { billTerm: string }) => b.billTerm === '第1期');
    const depositBill = findDepositBill(allLandlordBills);
    const bill1 = withDepositAmount(period1Bill, depositBill);
    const bill2 = after.json.data.landlordContract.bills.find((b: { billTerm: string }) => b.billTerm === '第2期');
    expect(stage1?.stageAmount).toBe('18000.00');
    expect(stage2?.stageAmount).toBe('18000.00');
    expect(bill1?.receivableAmount).toBe('21000.00');
    expect(period1Bill?.receivableAmount).toBe('18000.00');
    expect(depositBill?.receivableAmount).toBe('3000.00');
    expect(bill2?.receivableAmount).toBe('18000.00');
  });

  it('remake with settled 1/N bill term reuses generatedBillId', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-SLASH-REUSE-${stamp}`,
        doorNumber: `SR-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '斜杠期复用',
        landlordPhone: '13800139584',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 6,
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    createdHousingIds.push(housingId);

    const settledBillId = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const bill = await tx.financeBill.findFirst({
        where: { housingId, tradeDirection: 'PAYABLE', billTerm: '第1期', deletedAt: null },
      });
      expect(bill).toBeTruthy();
      const billId = bill!.id;
      const recv = toMoneyStr(bill!.receivableAmount);
      await tx.financeBill.update({
        where: { id: billId },
        data: { billTerm: '1/2期', billStatus: 'SETTLED', realAmount: recv, debtAmount: '0.00' },
      });
      return billId;
    });

    const detail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const remake = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: detail.json.data.version,
        needRemakeBill: true,
        depositMoney: '3000.00',
        paymentMethod: 6,
      },
    });
    expect(remake.status).toBe(200);
    const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(after.json.data.landlordContract.rentStages[0].generatedBillId).toBe(settledBillId);
  });

  it('tenant earnest refund PAYABLE uses tenant deposit permission (bidirectional roles)', async () => {
    const stamp = Date.now().toString().slice(-6);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.businessRuleConfig.upsert({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: DEMO_IDS.companyAlpha,
            scopeType: 'COMPANY',
            scopeId: DEMO_IDS.companyAlpha,
            ruleDomain: 'AUDIT_GATE',
            ruleKey: 'contract_gates',
          },
        },
        create: {
          companyId: DEMO_IDS.companyAlpha,
          scopeType: 'COMPANY',
          scopeId: DEMO_IDS.companyAlpha,
          ruleDomain: 'AUDIT_GATE',
          ruleKey: 'contract_gates',
          rulePayload: { earnestRefund: false, earnestRegister: false },
        },
        update: { rulePayload: { earnestRefund: false, earnestRegister: false } },
      });
    });

    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-TD-${stamp}`,
        doorNumber: `TD-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '2800.00',
        landlordNature: 'PERSONAL',
        landlordName: '定金权限房东',
        landlordPhone: '13800139200',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2028-12-31',
        joePrice: '2800.00',
        depositMoney: '2800.00',
        paymentMethod: 3,
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    const roomId = reg.json.data.rooms[0].id as string;
    createdHousingIds.push(housingId);
    createdRoomIds.push(roomId);

    const earnestRes = await req('POST', `/api/v1/rooms/${roomId}/register-deposit`, {
      token: adminToken,
      body: {
        depositAmount: '500.00',
        counterpartyName: '租客甲',
        counterpartyPhone: '13800139201',
        expectedMoveInDate: '2027-02-01',
      },
    });
    expect(earnestRes.status).toBe(200);

    const refundRes = await req('POST', `/api/v1/rooms/${roomId}/refund-deposit`, {
      token: adminToken,
      body: {
        earnestBillId: earnestRes.json.data.billId,
        refundAmount: '500.00',
        reason: '退定金回归',
        refundAccountName: '租客甲',
      },
    });
    expect(refundRes.status).toBe(200);

    const slice = {
      landlordFields: {
        landlordName: true,
        landlordPhone: true,
        purchasePrice: false,
        houseDeposit: false,
      },
      tenantFields: {
        tenantName: true,
        tenantPhone: true,
        leasePrice: true,
        tenantDeposit: true,
        assistantName: true,
      },
      creatorSelfBypass: false,
      salesmanSelfBypass: false,
      butlerSelfBypass: false,
    };
    const sliceInv = {
      landlordFields: {
        landlordName: true,
        landlordPhone: true,
        purchasePrice: true,
        houseDeposit: true,
      },
      tenantFields: {
        tenantName: false,
        tenantPhone: true,
        leasePrice: true,
        tenantDeposit: false,
        assistantName: true,
      },
      creatorSelfBypass: false,
      salesmanSelfBypass: false,
      butlerSelfBypass: false,
    };

    async function mintToken(roleSuffix: string, coreSlice: typeof slice, authCodes: string[]) {
      const posRes = await req('POST', '/api/v1/rbac/positions', {
        token: adminToken,
        body: {
          roleCode: `QFT-TD-${roleSuffix}-${stamp}`,
          roleName: `定金权限-${roleSuffix}-${stamp}`,
          dataRange: 'STORE',
          viewHousingDataMode: 1,
          authCodes,
          fieldMaskingConfig: {
            viewHouseJoePrice: coreSlice.landlordFields.purchasePrice,
            viewHouseDepositMoney: coreSlice.landlordFields.houseDeposit,
            viewTenantsDepositMoney: coreSlice.tenantFields.tenantDeposit,
            viewLeasePrice: coreSlice.tenantFields.leasePrice,
            viewHouseName: coreSlice.landlordFields.landlordName,
            viewTenantsName: coreSlice.tenantFields.tenantName,
          },
          corePermissions: { WHOLE: coreSlice, JOINT: coreSlice, CENTRALIZED: coreSlice },
          visibleRangePolicy: {
            viewRefineDataMode: 1,
            primaryScopeMode: 'ALL',
            canSeeCityIds: [],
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
      expect(posRes.status).toBe(201);
      const posId = posRes.json.data.id as string;
      createdPositionIds.push(posId);
      const userId = randomUUID();
      const memberId = randomUUID();
      createdUserIds.push(userId);
      createdMemberIds.push(memberId);
      const username = `qft.td.${roleSuffix}.${stamp}@demo.local`;
      await tenantPrisma.runtime.userAccount.create({
        data: {
          id: userId,
          username,
          realName: `定金测试-${roleSuffix}`,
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
            displayName: `定金测试-${roleSuffix}`,
            userNumber: `QFTTD${stamp}${roleSuffix}`,
            departmentId: DEMO_IDS.deptAlphaPudong,
            storeId: DEMO_IDS.storePudong,
            positionId: posId,
            employmentStatus: 'ACTIVE',
          },
        });
      });
      const login = await req('POST', '/api/v1/auth/login', {
        body: { account: username, password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
      });
      expect(login.status).toBe(200);
      return login.json.data.tokens.accessToken as string;
    }

    const canTenantNotLandlord = await mintToken('A', slice, [
      'lease:housing:view',
      'whole_look_tenant_info',
      'contract:treaty:view',
    ]);
    const canLandlordNotTenant = await mintToken('B', sliceInv, [
      'lease:housing:view',
      'whole_look_tenant_info',
      'contract:treaty:view',
    ]);

    const profA = await req('GET', `/api/v1/rooms/${roomId}/profile`, { token: canTenantNotLandlord });
    expect(profA.status).toBe(200);
    const depA = profA.json.data.depositBills.find(
      (b: { tradeDirection: string; sourceType: string }) =>
        b.sourceType === 'DEPOSIT_EARNEST' && b.tradeDirection === 'PAYABLE',
    );
    expect(depA).toBeTruthy();
    expect(depA.receivableAmount).toBe('500.00');

    const bundleA = await req('GET', `/api/v1/housings/${housingId}/classic-bundle`, {
      token: canTenantNotLandlord,
    });
    expect(bundleA.status).toBe(200);
    const earnA = bundleA.json.data.tenantBills.find((b: { summary: string }) =>
      String(b.summary).includes('定金退还'),
    );
    expect(earnA).toBeTruthy();
    expect(earnA.receivableAmount).toBe('500.00');
    expect(
      bundleA.json.data.landlordBills.every((b: { summary: string }) => !String(b.summary).includes('定金退还')),
    ).toBe(true);

    const bundleB = await req('GET', `/api/v1/housings/${housingId}/classic-bundle`, {
      token: canLandlordNotTenant,
    });
    expect(bundleB.status).toBe(200);
    const earnB = bundleB.json.data.tenantBills.find((b: { summary: string }) =>
      String(b.summary).includes('定金退还'),
    );
    expect(earnB).toBeTruthy();
    expect(earnB.receivableAmount).toBe('***');
    expect(
      bundleB.json.data.landlordBills.every((b: { summary: string }) => !String(b.summary).includes('定金退还')),
    ).toBe(true);

    const otherA = bundleA.json.data.otherPlans.find((b: { summary: string }) =>
      String(b.summary).includes('定金退还'),
    );
    const otherB = bundleB.json.data.otherPlans.find((b: { summary: string }) =>
      String(b.summary).includes('定金退还'),
    );
    expect(otherA).toBeTruthy();
    expect(otherA.counterpartyName).toBe('租客甲');
    expect(otherB).toBeTruthy();
    expect(otherB.counterpartyName).toContain('*');
    expect(otherB.counterpartyName).not.toBe('租客甲');

    const modal = await req('GET', `/api/v1/qft-replica/rooms/${roomId}/detail-modal`, { token: adminToken });
    expect(modal.status).toBe(200);
    const refundRow = modal.json.data.tenantBills.find(
      (b: { tradeDirection: string }) => b.tradeDirection === 'PAYABLE',
    );
    expect(refundRow).toBeTruthy();
    expect(refundRow.collectionStatus).not.toBe('未收');
    expect(refundRow.receivableAmount).toBe('0.00');
    expect(refundRow.payableAmount).toBe('500.00');
    expect(refundRow.otherReceivable).toBe('0.00');
    expect(refundRow.receivedAmount).toBe('0.00');

    const profB = await req('GET', `/api/v1/rooms/${roomId}/profile`, { token: canLandlordNotTenant });
    expect(profB.status).toBe(200);
    const depB = profB.json.data.depositBills.find(
      (b: { tradeDirection: string; sourceType: string }) =>
        b.sourceType === 'DEPOSIT_EARNEST' && b.tradeDirection === 'PAYABLE',
    );
    expect(depB).toBeTruthy();
    expect(depB.receivableAmount).toBe('***');
  });

  it('after store transfer, staff scoped to original store gets 404 on room profile', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-XF-${stamp}`,
        doorNumber: `XF-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '调店测试',
        landlordPhone: '13800139300',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2028-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    const roomId = reg.json.data.rooms[0].id as string;
    createdHousingIds.push(housingId);
    createdRoomIds.push(roomId);

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.storeFront.update({
        where: { id: DEMO_IDS.storeXuhui },
        data: { houseCodePrefix: 'XH' },
      });
      await tx.roomFollowUpRecord.create({
        data: {
          id: randomUUID(),
          companyId: DEMO_IDS.companyAlpha,
          roomId,
          followType: 'CALL',
          content: '调店前跟进',
          authorMemberId: DEMO_IDS.memberAlphaAdmin,
          authorName: '管理员',
        },
      });
      const landlordLc = await tx.contractTreaty.findFirst({
        where: { housingId, deletedAt: null, rentType: 'LANDLORD_PAYABLE' },
        select: { id: true },
      });
      const tenantContractId = randomUUID();
      await tx.contractTreaty.create({
        data: {
          id: tenantContractId,
          companyId: DEMO_IDS.companyAlpha,
          housingId,
          roomId,
          storeId: DEMO_IDS.storePudong,
          businessType: 'WHOLE',
          contractNo: `TC-XF-${stamp}`,
          rentType: 'TENANT_RECEIVABLE',
          contractType: 'STANDARD_ELECTRONIC',
          contractNature: 'NEW_SIGN',
          contractStatus: 'ACTIVE',
          counterpartyNameSnapshot: '调店租客',
          counterpartyPhoneEncrypted: encryptPii('13800139301'),
          counterpartyPhoneHash: hmacBlindIndex('13800139301'),
          counterpartyPhoneMasked: maskPhone('13800139301'),
          contractStart: new Date('2027-02-01T00:00:00Z'),
          contractEnd: new Date('2028-01-31T00:00:00Z'),
          rentPrice: '3000.00',
          propertyAddressSnapshot: '调店测试地址',
          houseCodeSnapshot: `XF-${stamp}`,
        },
      });
      await tx.repairWorkOrder.create({
        data: {
          id: randomUUID(),
          companyId: DEMO_IDS.companyAlpha,
          storeId: DEMO_IDS.storePudong,
          roomId,
          orderNo: `WO-XF-${stamp}`,
          description: '调店前工单',
        },
      });
      await tx.checkoutSubleaseRequest.create({
        data: {
          id: randomUUID(),
          companyId: DEMO_IDS.companyAlpha,
          contractId: tenantContractId,
          roomId,
          requestType: 'SUBLEASE',
          expectedDate: new Date('2027-06-01T00:00:00Z'),
          reason: '调店转租回归',
          status: 'PENDING',
        },
      });
      expect(landlordLc).toBeTruthy();
    });

    const transfer = await req('POST', '/api/v1/housings/transfer-store', {
      token: adminToken,
      body: {
        transferType: 1,
        businessType: 'WHOLE',
        beforeStoreId: DEMO_IDS.storePudong,
        afterStoreId: DEMO_IDS.storeXuhui,
        housingIds: [housingId],
      },
    });
    expect(transfer.status).toBe(200);

    const posRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `QFT-XF-${stamp}`,
        roleName: `仅浦东店-${stamp}`,
        dataRange: 'STORE',
        viewHousingDataMode: 1,
        authCodes: ['lease:housing:view', 'whole_look_tenant_info', 'contract:treaty:view'],
        fieldMaskingConfig: {},
        corePermissions: {
          WHOLE: CORE_SLICE_ALL_VISIBLE,
          JOINT: CORE_SLICE_ALL_VISIBLE,
          CENTRALIZED: CORE_SLICE_ALL_VISIBLE,
        },
        visibleRangePolicy: {
          viewRefineDataMode: 1,
          primaryScopeMode: 'ALL',
          canSeeCityIds: [],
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
    expect(posRes.status).toBe(201);
    const posId = posRes.json.data.id as string;
    createdPositionIds.push(posId);
    const userId = randomUUID();
    const memberId = randomUUID();
    createdUserIds.push(userId);
    createdMemberIds.push(memberId);
    const username = `qft.xf.${stamp}@demo.local`;
    await tenantPrisma.runtime.userAccount.create({
      data: {
        id: userId,
        username,
        realName: '浦东仅门店',
        phoneEncrypted: `enc-${userId}`,
        phoneHash: `ph-${userId}`,
        phoneMasked: '138****1111',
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
          displayName: '浦东仅门店',
          userNumber: `QFTXF${stamp}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: DEMO_IDS.storePudong,
          positionId: posId,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: username, password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.status).toBe(200);
    const pudongOnlyToken = login.json.data.tokens.accessToken as string;

    const blocked = await req('GET', `/api/v1/rooms/${roomId}/profile`, { token: pudongOnlyToken });
    expect(blocked.status).toBe(404);

    const xuhuiPosRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `QFT-XF2-${stamp}`,
        roleName: `仅徐汇店-${stamp}`,
        dataRange: 'STORE',
        viewHousingDataMode: 1,
        authCodes: ['lease:housing:view', 'whole_look_tenant_info', 'contract:treaty:view'],
        fieldMaskingConfig: {},
        corePermissions: {
          WHOLE: CORE_SLICE_ALL_VISIBLE,
          JOINT: CORE_SLICE_ALL_VISIBLE,
          CENTRALIZED: CORE_SLICE_ALL_VISIBLE,
        },
        visibleRangePolicy: {
          viewRefineDataMode: 1,
          primaryScopeMode: 'ALL',
          canSeeCityIds: [],
          canSeeStoreIds: [DEMO_IDS.storeXuhui],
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
    expect(xuhuiPosRes.status).toBe(201);
    createdPositionIds.push(xuhuiPosRes.json.data.id as string);
    const xuhuiUserId = randomUUID();
    const xuhuiMemberId = randomUUID();
    createdUserIds.push(xuhuiUserId);
    createdMemberIds.push(xuhuiMemberId);
    const xuhuiUsername = `qft.xf.xh.${stamp}@demo.local`;
    await tenantPrisma.runtime.userAccount.create({
      data: {
        id: xuhuiUserId,
        username: xuhuiUsername,
        realName: '徐汇仅门店',
        phoneEncrypted: `enc-${xuhuiUserId}`,
        phoneHash: `ph-${xuhuiUserId}`,
        phoneMasked: '138****2222',
        passwordHash: hashPassword(SEED_PASSWORD),
        status: 'ACTIVE',
      },
    });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: xuhuiMemberId,
          companyId: DEMO_IDS.companyAlpha,
          userId: xuhuiUserId,
          displayName: '徐汇仅门店',
          userNumber: `QFTXHXH${stamp}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: DEMO_IDS.storeXuhui,
          positionId: xuhuiPosRes.json.data.id,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const xuhuiLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: xuhuiUsername, password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(xuhuiLogin.status).toBe(200);
    const xuhuiToken = xuhuiLogin.json.data.tokens.accessToken as string;

    const allowed = await req('GET', `/api/v1/rooms/${roomId}/profile`, { token: xuhuiToken });
    expect(allowed.status).toBe(200);
    expect(allowed.json.data.followUps.length).toBeGreaterThanOrEqual(1);
    expect(allowed.json.data.repairOrders.some((w: { description: string }) => w.description === '调店前工单')).toBe(
      true,
    );
    expect(
      allowed.json.data.subleaseRecords.some((r: { remark: string }) => String(r.remark).includes('调店转租')),
    ).toBe(true);
  });

  it('FOCUS_ADD_HOUSING: rooms/import centralized row, CRM convert CENTRALIZED, complete-centralized preview return 403 without permission', async () => {
    const stamp = Date.now().toString().slice(-6);
    const importWb = XLSX.utils.book_new();
    const importWs = XLSX.utils.json_to_sheet([
      {
        '房源编号': `QFT-IMP-CEN-${stamp}`,
        门店: '浦东张江示范店',
        小区项目: '张江汤臣豪园',
        门牌号: `IMP-${stamp}`,
        房间号: '101',
        业态: '集中式',
        '定价(元)': '3200.00',
        '收房底价(元)': '2800.00',
      },
    ]);
    XLSX.utils.book_append_sheet(importWb, importWs, '房源导入');
    const importBuf = XLSX.write(importWb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const importDenied = await req('POST', '/api/v1/rooms/import', {
      token: writeNoFocusToken,
      body: { dataBase64: importBuf.toString('base64') },
    });
    expect(importDenied.status).toBe(403);

    const rhCreate = await req('POST', '/api/v1/crm/reserve-housings', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        businessType: 'CENTRALIZED',
        plateType: 'PRIVATE',
        propertyAddress: `QFT储备集中-${stamp}`,
        ownerSurname: '集中业主',
        ownerPhone: '13800139400',
        expectedPrice: '3000.00',
      },
    });
    expect(rhCreate.status).toBe(201);
    const rhId = rhCreate.json.data.id as string;
    createdReserveHousingIds.push(rhId);

    const subApp = await req('POST', `/api/v1/crm/reserve-housings/${rhId}/submit-approval`, { token: adminToken });
    expect(subApp.status).toBe(200);
    const apprId = subApp.json.data.approvalId as string;
    createdApprovalIds.push(apprId);
    const apprDetail = await req('GET', `/api/v1/approvals/${apprId}`, { token: adminToken });
    expect(apprDetail.status).toBe(200);
    const approve = await req('POST', `/api/v1/approvals/${apprId}/decision`, {
      token: adminToken,
      body: { decision: 'APPROVE', comment: 'QFT 储备集中审批', version: apprDetail.json.data.version },
    });
    expect(approve.status).toBe(200);

    const convertDenied = await req('POST', `/api/v1/crm/reserve-housings/${rhId}/convert`, {
      token: writeNoFocusToken,
      body: {
        communityId: DEMO_IDS.communityAlpha1,
        doorNumber: `CEN-${stamp}`,
        roomNumber: '101',
        pricingAmount: '3200.00',
        ownerFloorPrice: '2800.00',
      },
    });
    expect(convertDenied.status).toBe(403);

    const proj = await req('POST', '/api/v1/housings/register-project', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'CENTRALIZED',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-PREV-${stamp}`,
        landlordPhone: '13800139401',
      },
    });
    expect(proj.status).toBe(201);
    const housingId = proj.json.data.id as string;
    createdHousingIds.push(housingId);

    const previewDenied = await req('POST', `/api/v1/housings/${housingId}/complete-centralized-registration/preview`, {
      token: writeNoFocusToken,
      body: {
        roomTypes: [{ roomTypeName: '大床房', pricingAmount: '3200.00', roomNumbers: ['P1'] }],
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
      },
    });
    expect(previewDenied.status).toBe(403);
  });

  it('media: same-tenant cross-store Bearer on signed file URL returns 404', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-MCS-${stamp}`,
        doorNumber: `MCS-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordPhone: '13800139410',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2028-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
      },
    });
    expect(reg.status).toBe(201);
    const roomId = reg.json.data.rooms[0].id as string;
    createdHousingIds.push(reg.json.data.id);
    createdRoomIds.push(roomId);

    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const upload = await req('POST', `/api/v1/rooms/${roomId}/media`, {
      token: adminToken,
      body: {
        mediaCategory: 'PHOTO',
        spaceTag: '客厅',
        fileName: 'cross-store.png',
        mimeType: 'image/png',
        dataBase64: tinyPng,
      },
    });
    expect(upload.status).toBe(201);
    createdMediaIds.push(upload.json.data.id);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const asset = await tx.roomMediaAsset.findFirst({ where: { id: upload.json.data.id as string } });
      if (asset?.storagePath && !asset.storagePath.startsWith('demo-svg:')) {
        createdMediaStoragePaths.push(asset.storagePath);
      }
    });
    const fileToken = upload.json.data.fileToken as string;

    const xuhuiOnlyPos = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `QFT-MCS-${stamp}`,
        roleName: `徐汇跨店媒体-${stamp}`,
        dataRange: 'STORE',
        viewHousingDataMode: 1,
        authCodes: ['lease:housing:view', 'whole_look_tenant_info'],
        fieldMaskingConfig: {},
        corePermissions: {
          WHOLE: CORE_SLICE_ALL_VISIBLE,
          JOINT: CORE_SLICE_ALL_VISIBLE,
          CENTRALIZED: CORE_SLICE_ALL_VISIBLE,
        },
        visibleRangePolicy: {
          viewRefineDataMode: 1,
          primaryScopeMode: 'ALL',
          canSeeCityIds: [],
          canSeeStoreIds: [DEMO_IDS.storeXuhui],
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
    expect(xuhuiOnlyPos.status).toBe(201);
    createdPositionIds.push(xuhuiOnlyPos.json.data.id as string);
    const userId = randomUUID();
    const memberId = randomUUID();
    createdUserIds.push(userId);
    createdMemberIds.push(memberId);
    const username = `qft.mcs.${stamp}@demo.local`;
    await tenantPrisma.runtime.userAccount.create({
      data: {
        id: userId,
        username,
        realName: '徐汇跨店测媒体',
        phoneEncrypted: `enc-${userId}`,
        phoneHash: `ph-${userId}`,
        phoneMasked: '138****3333',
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
          displayName: '徐汇跨店测媒体',
          userNumber: `QFTMCS${stamp}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: DEMO_IDS.storeXuhui,
          positionId: xuhuiOnlyPos.json.data.id,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: username, password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.status).toBe(200);
    const xuhuiToken = login.json.data.tokens.accessToken as string;

    const crossStore = await req('GET', `/api/v1/media/files/${DEMO_IDS.companyAlpha}/${fileToken}`, {
      token: xuhuiToken,
      raw: true,
    });
    expect(crossStore.status).toBe(404);
  });

  it('media: after store transfer, prior signed URL returns 404 for staff scoped to original store', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-MSIG-${stamp}`,
        doorNumber: `SIG-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordPhone: '13800139420',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2028-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    const roomId = reg.json.data.rooms[0].id as string;
    createdHousingIds.push(housingId);
    createdRoomIds.push(roomId);

    const pudongPos = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `QFT-MSIG-${stamp}`,
        roleName: `浦东媒体签名-${stamp}`,
        dataRange: 'STORE',
        viewHousingDataMode: 1,
        authCodes: ['lease:housing:view', 'whole_look_tenant_info', 'lease:housing:write'],
        fieldMaskingConfig: {},
        corePermissions: {
          WHOLE: CORE_SLICE_ALL_VISIBLE,
          JOINT: CORE_SLICE_ALL_VISIBLE,
          CENTRALIZED: CORE_SLICE_ALL_VISIBLE,
        },
        visibleRangePolicy: {
          viewRefineDataMode: 1,
          primaryScopeMode: 'ALL',
          canSeeCityIds: [],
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
    expect(pudongPos.status).toBe(201);
    createdPositionIds.push(pudongPos.json.data.id as string);
    const userId = randomUUID();
    const memberId = randomUUID();
    createdUserIds.push(userId);
    createdMemberIds.push(memberId);
    const username = `qft.msig.${stamp}@demo.local`;
    await tenantPrisma.runtime.userAccount.create({
      data: {
        id: userId,
        username,
        realName: '浦东签名员工',
        phoneEncrypted: `enc-${userId}`,
        phoneHash: `ph-${userId}`,
        phoneMasked: '138****2222',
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
          displayName: '浦东签名员工',
          userNumber: `QFTMSIG${stamp}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: DEMO_IDS.storePudong,
          positionId: pudongPos.json.data.id,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const staffLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: username, password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(staffLogin.status).toBe(200);
    const pudongStaffToken = staffLogin.json.data.tokens.accessToken as string;

    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const upload = await req('POST', `/api/v1/rooms/${roomId}/media`, {
      token: pudongStaffToken,
      body: {
        mediaCategory: 'PHOTO',
        spaceTag: '客厅',
        fileName: 'transfer-sig.png',
        mimeType: 'image/png',
        dataBase64: tinyPng,
      },
    });
    expect(upload.status).toBe(201);
    createdMediaIds.push(upload.json.data.id);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const asset = await tx.roomMediaAsset.findFirst({ where: { id: upload.json.data.id as string } });
      if (asset?.storagePath && !asset.storagePath.startsWith('demo-svg:')) {
        createdMediaStoragePaths.push(asset.storagePath);
      }
    });
    const signedUrl = upload.json.data.url as string;

    const freshSig = await req('GET', signedUrl.replace(/^\/api\/v1/, '/api/v1'), { raw: true });
    expect(freshSig.status).toBe(200);

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.storeFront.update({
        where: { id: DEMO_IDS.storeXuhui },
        data: { houseCodePrefix: 'XH' },
      });
    });

    const transfer = await req('POST', '/api/v1/housings/transfer-store', {
      token: adminToken,
      body: {
        transferType: 1,
        businessType: 'WHOLE',
        beforeStoreId: DEMO_IDS.storePudong,
        afterStoreId: DEMO_IDS.storeXuhui,
        housingIds: [housingId],
      },
    });
    expect(transfer.status).toBe(200);

    const staleSig = await req('GET', signedUrl.replace(/^\/api\/v1/, '/api/v1'), { raw: true });
    expect(staleSig.status).toBe(404);
  });

  it('irregular pay disorder: payCount 2 first in array still masks deposit on payCount 1 in landlord-detail', async () => {
    const stamp = Date.now().toString().slice(-6);
    const disorderedStages = [
      {
        payCount: 2,
        startDate: '2027-07-01',
        endDate: '2027-12-31',
        dueDate: '2027-07-01',
        freeRentDays: 0,
        stageAmount: '18000.00',
      },
      {
        payCount: 1,
        startDate: '2027-01-01',
        endDate: '2027-06-30',
        dueDate: '2027-01-01',
        freeRentDays: 0,
        stageAmount: '18000.00',
      },
    ];
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-IRD-${stamp}`,
        doorNumber: `IRD-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '乱序不规则',
        landlordPhone: '13800139430',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: -1,
        irregularPayList: disorderedStages,
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    createdHousingIds.push(housingId);
    createdRoomIds.push(reg.json.data.rooms[0].id as string);

    const priceOnlySlice = {
      landlordFields: {
        landlordName: true,
        landlordPhone: true,
        purchasePrice: true,
        houseDeposit: false,
      },
      tenantFields: {
        tenantName: true,
        tenantPhone: true,
        leasePrice: true,
        tenantDeposit: true,
        assistantName: true,
      },
      creatorSelfBypass: false,
      salesmanSelfBypass: false,
      butlerSelfBypass: false,
    };
    const posRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `QFT-IRD-${stamp}`,
        roleName: `能价不能押乱序-${stamp}`,
        dataRange: 'STORE',
        viewHousingDataMode: 1,
        authCodes: ['lease:housing:view', 'whole_look_tenant_info', 'contract:treaty:view'],
        fieldMaskingConfig: {
          viewHouseJoePrice: true,
          viewHouseDepositMoney: false,
        },
        corePermissions: { WHOLE: priceOnlySlice, JOINT: priceOnlySlice, CENTRALIZED: priceOnlySlice },
        visibleRangePolicy: {
          viewRefineDataMode: 1,
          primaryScopeMode: 'ALL',
          canSeeCityIds: [],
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
    expect(posRes.status).toBe(201);
    createdPositionIds.push(posRes.json.data.id as string);
    const userId = randomUUID();
    const memberId = randomUUID();
    createdUserIds.push(userId);
    createdMemberIds.push(memberId);
    const username = `qft.ird.${stamp}@demo.local`;
    await tenantPrisma.runtime.userAccount.create({
      data: {
        id: userId,
        username,
        realName: '乱序脱敏',
        phoneEncrypted: `enc-${userId}`,
        phoneHash: `ph-${userId}`,
        phoneMasked: '138****5555',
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
          displayName: '乱序脱敏',
          userNumber: `QFTIRD${stamp}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: DEMO_IDS.storePudong,
          positionId: posRes.json.data.id,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: username, password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.status).toBe(200);
    const restrictedToken = login.json.data.tokens.accessToken as string;

    const detail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: restrictedToken });
    expect(detail.status).toBe(200);
    const stages = detail.json.data.landlordContract.rentStages as Array<{ payCount: number; stageAmount: string }>;
    expect(stages.length).toBeGreaterThanOrEqual(2);
    const stage1 = stages.find((s) => s.payCount === 1);
    const stage2 = stages.find((s) => s.payCount === 2);
    expect(stage1).toBeTruthy();
    expect(stage2).toBeTruthy();
    expect(stage1!.stageAmount).toBe('***');
    expect(stage2!.stageAmount).not.toBe('***');
    expect(stage2!.stageAmount).toBe('18000.00');
    const bills = detail.json.data.landlordContract.bills as Array<{
      billTerm: string;
      receivableAmount: string;
    }>;
    const bill1 = bills.find((b) => b.billTerm === '第1期');
    const bill2 = bills.find((b) => b.billTerm === '第2期');
    expect(bill1).toBeTruthy();
    expect(bill2).toBeTruthy();
    expect(bill1!.receivableAmount).toBe('***');
    expect(bill2!.receivableAmount).toBe('18000.00');

    const adminDetail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(adminDetail.status).toBe(200);
    const adminBills = adminDetail.json.data.landlordContract.bills as Array<{
      billTerm: string;
      receivableAmount: string;
    }>;
    const adminPeriod1 = adminBills.find((b) => b.billTerm === '第1期');
    const adminDeposit = findDepositBill(adminBills);
    const adminBill1 = withDepositAmount(adminPeriod1, adminDeposit);
    const adminBill2 = adminBills.find((b) => b.billTerm === '第2期');
    expect(adminBill1).toBeTruthy();
    expect(adminBill2).toBeTruthy();
    expect(adminBill1!.receivableAmount).toBe('21000.00');
    expect(adminPeriod1!.receivableAmount).toBe('18000.00');
    expect(adminDeposit?.receivableAmount).toBe('3000.00');
    expect(adminBill2!.receivableAmount).toBe('18000.00');
  });

  it('rejects nested mask on centralized register-project save and continue registration', async () => {
    const stamp = Date.now().toString().slice(-6);
    const base = {
      storeId: DEMO_IDS.storePudong,
      communityId: DEMO_IDS.communityAlpha1,
      businessType: 'CENTRALIZED',
      trustType: 'LEASED_FROM_LANDLORD',
      houseCode: `QFT-MASK-${stamp}`,
      projectName: '嵌套掩码测试',
      salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
      partners: [{ name: '张*三', shareRatio: 50 }],
    };
    const deniedSave = await req('POST', '/api/v1/housings/register-project', { token: adminToken, body: base });
    expect(deniedSave.status).toBe(400);
    expect(String(deniedSave.json.error?.message ?? '')).toMatch(/掩码/);

    const saved = await req('POST', '/api/v1/housings/register-project', {
      token: adminToken,
      body: {
        ...base,
        partners: [{ name: '张三', shareRatio: 50 }],
        withdraw: [],
      },
    });
    expect(saved.status).toBe(201);
    const housingId = saved.json.data.id as string;
    createdHousingIds.push(housingId);

    const deniedContinue = await req('POST', `/api/v1/housings/${housingId}/complete-centralized-registration`, {
      token: adminToken,
      body: {
        roomTypes: [{ roomTypeName: '标间', pricingAmount: '3000.00', roomNumbers: [`M${stamp}`] }],
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
        withdraw: [{ costName: '物业扣款', costMethod: 1, costMoney: '****' }],
      },
    });
    expect(deniedContinue.status).toBe(400);
    expect(String(deniedContinue.json.error?.message ?? '')).toMatch(/掩码/);
  });

  it('continue centralized registration rejects merged draft nested mask when request body is clean', async () => {
    const stamp = Date.now().toString().slice(-6);
    const saved = await req('POST', '/api/v1/housings/register-project', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'CENTRALIZED',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-MDR-${stamp}`,
        projectName: '草稿掩码合并',
        salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
        partners: [{ name: '张三', shareRatio: 50 }],
        withdraw: [],
      },
    });
    expect(saved.status).toBe(201);
    const housingId = saved.json.data.id as string;
    createdHousingIds.push(housingId);

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const housing = await tx.housing.findFirstOrThrow({ where: { id: housingId } });
      const draft =
        housing.projectRegistrationDraft && typeof housing.projectRegistrationDraft === 'object'
          ? ({ ...(housing.projectRegistrationDraft as Record<string, unknown>) } as Record<string, unknown>)
          : { version: 1, incompleteProject: true, trustType: 'LEASED_FROM_LANDLORD' };
      const hostingTerms = {
        ...((draft.hostingContractTerms as Record<string, unknown> | undefined) ?? {}),
        partners: [{ name: '张*三', shareRatio: 50 }],
      };
      await tx.housing.update({
        where: { id: housingId },
        data: {
          projectRegistrationDraft: {
            ...draft,
            hostingContractTerms: hostingTerms,
          } as Prisma.InputJsonValue,
        },
      });
    });

    const denied = await req('POST', `/api/v1/housings/${housingId}/complete-centralized-registration`, {
      token: adminToken,
      body: {
        roomTypes: [{ roomTypeName: '标间', pricingAmount: '3000.00', roomNumbers: [`MDR${stamp}`] }],
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
        partners: [{ name: '李四', shareRatio: 50 }],
      },
    });
    expect(denied.status).toBe(400);
    expect(String(denied.json.error?.message ?? '')).toMatch(/掩码/);
  });

  it('extending hostingEndTime without needRemakeBill re-validates irregular stage coverage', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-EXT-${stamp}`,
        doorNumber: `EXT-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '延长托管测试',
        landlordPhone: '13800139555',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: -1,
        irregularPayList: [
          {
            payCount: 1,
            startDate: '2027-01-01',
            endDate: '2027-06-30',
            dueDate: '2027-01-01',
            stageAmount: '18000.00',
          },
          {
            payCount: 2,
            startDate: '2027-07-01',
            endDate: '2027-12-31',
            dueDate: '2027-07-01',
            stageAmount: '18000.00',
          },
        ],
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    createdHousingIds.push(housingId);

    const detail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(detail.status).toBe(200);

    const extendDenied = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: detail.json.data.version,
        hostingEndTime: '2028-12-31',
        needRemakeBill: false,
      },
    });
    expect(extendDenied.status).toBe(400);
    expect(String(extendDenied.json.error?.message ?? '')).toMatch(/托管结束|分期|覆盖/);
  });

  it('classic bundle: price-only landlord cannot infer deposit from payable period-1 net (bidirectional)', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-P1N-${stamp}`,
        doorNumber: `P1N-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '首期净额脱敏',
        landlordPhone: '13800139560',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    const roomId = reg.json.data.rooms[0].id as string;
    createdHousingIds.push(housingId);
    createdRoomIds.push(roomId);

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, companyId: DEMO_IDS.companyAlpha, rentType: 'LANDLORD_PAYABLE' },
      });
      const feeSubject = await tx.feeSubject.findFirst({ where: { isActive: true }, select: { id: true } });
      expect(lc).toBeTruthy();
      expect(feeSubject?.id).toBeTruthy();
      await tx.financeBill.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          billCode: `QFT-SLASH-${stamp}`,
          storeId: DEMO_IDS.storePudong,
          housingId,
          roomId,
          contractId: lc!.id,
          sourceType: 'CONTRACT_CYCLE',
          tradeDirection: 'PAYABLE',
          counterpartyType: 'LANDLORD',
          counterpartyName: '首期净额脱敏',
          propertyAddressSnapshot: '示例地址',
          houseCodeSnapshot: `QFT-P1N-${stamp}`,
          billTerm: '1/2期',
          billPeriodStart: new Date('2027-01-01T00:00:00Z'),
          billPeriodEnd: new Date('2027-03-31T00:00:00Z'),
          tradeDate: new Date('2027-01-01T00:00:00Z'),
          receivableAmount: '12000.00',
          realAmount: '0.00',
          debtAmount: '12000.00',
          billStatus: 'PENDING',
          salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
          items: {
            create: {
              companyId: DEMO_IDS.companyAlpha,
              billItemCode: `QFT-SLASH-ITEM-${stamp}`,
              feeSubjectId: feeSubject!.id,
              level1Code: 'expend',
              level2Code: 'rent',
              tradeDirection: 'PAYABLE',
              itemTradeDate: new Date('2027-01-01T00:00:00Z'),
              periodStart: new Date('2027-01-01T00:00:00Z'),
              periodEnd: new Date('2027-03-31T00:00:00Z'),
              amount: '12000.00',
              costBearingParty: 'LANDLORD',
            },
          },
        },
      });
    });

    const priceOnlySlice = {
      landlordFields: {
        landlordName: true,
        landlordPhone: true,
        purchasePrice: true,
        houseDeposit: false,
      },
      tenantFields: {
        tenantName: true,
        tenantPhone: true,
        leasePrice: true,
        tenantDeposit: true,
        assistantName: true,
      },
      creatorSelfBypass: false,
      salesmanSelfBypass: false,
      butlerSelfBypass: false,
    };
    const depositOnlySlice = {
      landlordFields: {
        landlordName: true,
        landlordPhone: true,
        purchasePrice: false,
        houseDeposit: true,
      },
      tenantFields: {
        tenantName: true,
        tenantPhone: true,
        leasePrice: true,
        tenantDeposit: true,
        assistantName: true,
      },
      creatorSelfBypass: false,
      salesmanSelfBypass: false,
      butlerSelfBypass: false,
    };

    async function mint(slice: typeof priceOnlySlice, suffix: string) {
      const posRes = await req('POST', '/api/v1/rbac/positions', {
        token: adminToken,
        body: {
          roleCode: `QFT-P1N-${suffix}-${stamp}`,
          roleName: `首期净额-${suffix}-${stamp}`,
          dataRange: 'STORE',
          viewHousingDataMode: 1,
          authCodes: ['lease:housing:view', 'whole_look_tenant_info', 'contract:treaty:view'],
          fieldMaskingConfig: {
            viewHouseJoePrice: slice.landlordFields.purchasePrice,
            viewHouseDepositMoney: slice.landlordFields.houseDeposit,
          },
          corePermissions: { WHOLE: slice, JOINT: slice, CENTRALIZED: slice },
          visibleRangePolicy: {
            viewRefineDataMode: 1,
            primaryScopeMode: 'ALL',
            canSeeCityIds: [],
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
      expect(posRes.status).toBe(201);
      createdPositionIds.push(posRes.json.data.id as string);
      const userId = randomUUID();
      const memberId = randomUUID();
      createdUserIds.push(userId);
      createdMemberIds.push(memberId);
      const username = `qft.p1n.${suffix}.${stamp}@demo.local`;
      await tenantPrisma.runtime.userAccount.create({
        data: {
          id: userId,
          username,
          realName: `首期-${suffix}`,
          phoneEncrypted: `enc-${userId}`,
          phoneHash: `ph-${userId}`,
          phoneMasked: '138****7777',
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
            displayName: `首期-${suffix}`,
            userNumber: `QFTP1N${suffix}${stamp}`,
            departmentId: DEMO_IDS.deptAlphaPudong,
            storeId: DEMO_IDS.storePudong,
            positionId: posRes.json.data.id,
            employmentStatus: 'ACTIVE',
          },
        });
      });
      const login = await req('POST', '/api/v1/auth/login', {
        body: { account: username, password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
      });
      expect(login.status).toBe(200);
      return login.json.data.tokens.accessToken as string;
    }

    const detailForFlow = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(detailForFlow.status).toBe(200);
    const slashBill = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.financeBill.findFirstOrThrow({
        where: { housingId, billTerm: '1/2期', tradeDirection: 'PAYABLE', deletedAt: null },
        select: { id: true, version: true, debtAmount: true },
      }),
    );
    const settleSlash = await req('POST', `/api/v1/finance/bills/${slashBill.id}/settle`, {
      token: adminToken,
      headers: { 'Idempotency-Key': `qft-p1n-flow-${stamp}-${randomUUID()}` },
      body: {
        paymentMethodCode: 'wechat_pay',
        tradeAmount: toMoneyStr(slashBill.debtAmount),
        transactionAt: '2027-02-01T10:00:00.000Z',
        evidencePictureUrls: [],
        version: slashBill.version,
      },
    });
    expect(settleSlash.status).toBe(200);

    const priceToken = await mint(priceOnlySlice, 'price');
    const depositToken = await mint(depositOnlySlice, 'dep');

    const bundlePrice = await req('GET', `/api/v1/housings/${housingId}/classic-bundle`, { token: priceToken });
    expect(bundlePrice.status).toBe(200);
    const bundleDep = await req('GET', `/api/v1/housings/${housingId}/classic-bundle`, { token: depositToken });
    expect(bundleDep.status).toBe(200);

    const detailPrice = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: priceToken });
    const detailDep = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: depositToken });
    expect(detailPrice.status).toBe(200);
    expect(detailDep.status).toBe(200);

    const stage1Price = detailPrice.json.data.landlordContract.rentStages.find(
      (s: { payCount: number }) => s.payCount === 1,
    );
    const stage1Dep = detailDep.json.data.landlordContract.rentStages.find(
      (s: { payCount: number }) => s.payCount === 1,
    );
    expect(stage1Price.stageAmount).toBe('***');
    expect(stage1Dep.stageAmount).toBe('***');

    const bill1Price = detailPrice.json.data.landlordContract.bills.find(
      (b: { billTerm: string }) => b.billTerm === '第1期',
    );
    const bill1Dep = detailDep.json.data.landlordContract.bills.find((b: { billTerm: string }) => b.billTerm === '第1期');
    expect(bill1Price.receivableAmount).toBe('***');
    expect(bill1Dep.receivableAmount).toBe('***');

    const billP1Price = bundlePrice.json.data.landlordBills.find(
      (b: { billTerm?: string }) => b.billTerm === '第1期',
    );
    const billP1Dep = bundleDep.json.data.landlordBills.find((b: { billTerm?: string }) => b.billTerm === '第1期');
    const slashPrice = bundlePrice.json.data.landlordBills.find(
      (b: { billTerm?: string }) => b.billTerm === '1/2期',
    );
    expect(billP1Price).toBeTruthy();
    expect(billP1Dep).toBeTruthy();
    expect(slashPrice).toBeTruthy();
    expect(billP1Price.receivableAmount).toBe('***');
    expect(billP1Dep.receivableAmount).toBe('***');
    expect(slashPrice.receivableAmount).toBe('***');

    const bundleAdmin = await req('GET', `/api/v1/housings/${housingId}/classic-bundle`, { token: adminToken });
    expect(bundleAdmin.status).toBe(200);
    const period1AdminBill = bundleAdmin.json.data.landlordBills.find(
      (b: { billTerm?: string }) => b.billTerm === '第1期',
    );
    const depositAdminBill = findDepositBill(bundleAdmin.json.data.landlordBills);
    const billP1Admin = withDepositAmount(period1AdminBill, depositAdminBill);
    expect(billP1Admin).toBeTruthy();
    expect(billP1Admin.receivableAmount).toBe('12000.00');
    expect(period1AdminBill.receivableAmount).toBe('9000.00');
    expect(depositAdminBill?.receivableAmount).toBe('3000.00');
    expect(bundleAdmin.json.data.flows.length).toBeGreaterThanOrEqual(1);
    expect(bundlePrice.json.data.flows.length).toBeGreaterThanOrEqual(1);
    expect(bundleAdmin.json.data.flows.some((f: { tradeAmount: string }) => f.tradeAmount === '12000.00')).toBe(true);
    for (const fl of bundlePrice.json.data.flows) {
      expect(fl.tradeAmount).toBe('***');
    }

    const fullSlice = {
      landlordFields: {
        landlordName: true,
        landlordPhone: true,
        purchasePrice: true,
        houseDeposit: true,
      },
      tenantFields: {
        tenantName: true,
        tenantPhone: true,
        leasePrice: true,
        tenantDeposit: true,
        assistantName: true,
      },
      creatorSelfBypass: false,
      salesmanSelfBypass: false,
      butlerSelfBypass: false,
    };
    const fullToken = await mint(fullSlice, 'full');
    const profileFull = await req('GET', `/api/v1/rooms/${roomId}/profile`, { token: fullToken });
    expect(profileFull.status).toBe(200);
    const profilePriceOnly = await req('GET', `/api/v1/rooms/${roomId}/profile`, { token: priceToken });
    expect(profilePriceOnly.status).toBe(200);
    const period1Full = profileFull.json.data.arrearsBills.find(
      (b: { billTerm?: string }) => b.billTerm === '第1期',
    );
    const depositFull = findDepositBill(profileFull.json.data.arrearsBills);
    const p1Full = withDepositAmount(period1Full, depositFull);
    const p1Price = profilePriceOnly.json.data.arrearsBills.find(
      (b: { billTerm?: string }) => b.billTerm === '第1期',
    );
    expect(p1Full).toBeTruthy();
    expect(p1Price).toBeTruthy();
    expect(p1Full.debtAmount).toBe('12000.00');
    expect(period1Full.debtAmount).toBe('9000.00');
    expect(depositFull?.debtAmount ?? depositFull?.receivableAmount).toBe('3000.00');
    expect(p1Price.debtAmount).toBe('***');
    expect(profileFull.json.data.financeFlows.length).toBeGreaterThanOrEqual(1);
    expect(profilePriceOnly.json.data.financeFlows.length).toBeGreaterThanOrEqual(1);
    for (const f of profilePriceOnly.json.data.financeFlows) {
      expect(f.tradeAmount).toBe('***');
    }
    for (const b of profilePriceOnly.json.data.arrearsBills) {
      if (b.billTerm === '第1期' || b.billTerm === '1/2期') {
        expect(b.debtAmount).toBe('***');
      }
    }
  });

  it('SELF data range: roomButlerMemberId does not grant core bypass; governance approval not visible via butler only', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-SELF-${stamp}`,
        doorNumber: `SELF-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordPhone: '13800139440',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2028-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    const roomId = reg.json.data.rooms[0].id as string;
    createdHousingIds.push(housingId);
    createdRoomIds.push(roomId);

    const selfSlice = {
      landlordFields: {
        landlordName: true,
        landlordPhone: true,
        purchasePrice: false,
        houseDeposit: true,
      },
      tenantFields: {
        tenantName: true,
        tenantPhone: true,
        leasePrice: true,
        tenantDeposit: true,
        assistantName: true,
      },
      creatorSelfBypass: false,
      salesmanSelfBypass: false,
      butlerSelfBypass: true,
    };
    const posRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `QFT-SELF-${stamp}`,
        roleName: `本人房经办-${stamp}`,
        dataRange: 'SELF',
        viewHousingDataMode: 1,
        authCodes: [
          'lease:housing:view',
          'lease:housing:write',
          'whole_look_tenant_info',
          'approval:business:view',
        ],
        fieldMaskingConfig: { viewHouseJoePrice: true },
        corePermissions: { WHOLE: selfSlice, JOINT: selfSlice, CENTRALIZED: selfSlice },
        visibleRangePolicy: {
          viewRefineDataMode: 1,
          primaryScopeMode: 'SELF_RELATED',
          canSeeCityIds: [],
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
    expect(posRes.status).toBe(201);
    const posId = posRes.json.data.id as string;
    createdPositionIds.push(posId);
    const selfUserId = randomUUID();
    const selfMemberId = randomUUID();
    createdUserIds.push(selfUserId);
    createdMemberIds.push(selfMemberId);
    const selfUsername = `qft.self.${stamp}@demo.local`;
    await tenantPrisma.runtime.userAccount.create({
      data: {
        id: selfUserId,
        username: selfUsername,
        realName: '本人经办测试',
        phoneEncrypted: `enc-${selfUserId}`,
        phoneHash: `ph-${selfUserId}`,
        phoneMasked: '138****6666',
        passwordHash: hashPassword(SEED_PASSWORD),
        status: 'ACTIVE',
      },
    });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: selfMemberId,
          companyId: DEMO_IDS.companyAlpha,
          userId: selfUserId,
          displayName: '本人经办测试',
          userNumber: `QFTSELF${stamp}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: DEMO_IDS.storePudong,
          positionId: posId,
          employmentStatus: 'ACTIVE',
        },
      });
      await tx.room.update({
        where: { id: roomId },
        data: {
          roomButlerMemberId: selfMemberId,
          helperMemberId: null,
          salesmanMemberId: DEMO_IDS.memberAlphaAgent,
          butlerMemberId: null,
          creatorMemberId: DEMO_IDS.memberAlphaAgent,
          ownerFloorPrice: '3200.00',
        },
      });
      await tx.housing.update({
        where: { id: housingId },
        data: {
          creatorMemberId: DEMO_IDS.memberAlphaAgent,
          salesmanMemberId: selfMemberId,
          ownerFloorPrice: '3200.00',
        },
      });
    });
    const selfLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: selfUsername, password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(selfLogin.status).toBe(200);
    const selfToken = selfLogin.json.data.tokens.accessToken as string;
    const selfScope = await req('PUT', '/api/v1/auth/work-context', {
      token: selfToken,
      body: { mode: 'STORE', storeId: DEMO_IDS.storePudong },
    });
    expect(selfScope.status).toBe(200);

    const roomDetail = await req('GET', `/api/v1/rooms/${roomId}`, { token: selfToken });
    expect(roomDetail.status).toBe(200);
    expect(roomDetail.json.data.ownerFloorPrice).toBeNull();

    const coupon = await req('POST', `/api/v1/rooms/${roomId}/coupons`, {
      token: adminToken,
      body: { couponName: 'QFT测试券', couponType: 'CASH', amount: '50.00', reason: 'SELF治理测试' },
    });
    expect(coupon.status).toBe(200);
    const approvalId = coupon.json.data.approvalId as string;
    createdApprovalIds.push(approvalId);

    const deniedApproval = await req('GET', `/api/v1/approvals/${approvalId}`, { token: selfToken });
    expect(deniedApproval.status).toBe(404);
  });

  it('housing detail room ownerFloorPrice visible to admin and null for STORE without price permission', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-FLR-${stamp}`,
        doorNumber: `FLR-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3200.00',
        landlordNature: 'PERSONAL',
        landlordName: '底价详情',
        landlordPhone: '13800139585',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3200.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    createdHousingIds.push(housingId);

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const room = await tx.room.findFirst({ where: { housingId, deletedAt: null } });
      expect(room).toBeTruthy();
      await tx.room.update({
        where: { id: room!.id },
        data: { ownerFloorPrice: '2900.00' },
      });
    });

    const adminDetail = await req('GET', `/api/v1/housings/${housingId}`, { token: adminToken });
    expect(adminDetail.status).toBe(200);
    expect(adminDetail.json.data.rooms[0].ownerFloorPrice).toBe('2900.00');

    const noPriceSlice = {
      landlordFields: {
        landlordName: true,
        landlordPhone: true,
        purchasePrice: false,
        houseDeposit: true,
      },
      tenantFields: {
        tenantName: true,
        tenantPhone: true,
        leasePrice: true,
        tenantDeposit: true,
        assistantName: true,
      },
      creatorSelfBypass: false,
      salesmanSelfBypass: false,
      butlerSelfBypass: false,
    };
    const posRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `QFT-FLR-${stamp}`,
        roleName: `无底权限-${stamp}`,
        dataRange: 'STORE',
        viewHousingDataMode: 1,
        authCodes: ['lease:housing:view', 'whole_look__housing_info'],
        fieldMaskingConfig: { viewHouseJoePrice: false, viewHouseDepositMoney: true },
        corePermissions: { WHOLE: noPriceSlice, JOINT: noPriceSlice, CENTRALIZED: noPriceSlice },
        visibleRangePolicy: {
          viewRefineDataMode: 1,
          primaryScopeMode: 'ALL',
          canSeeCityIds: [],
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
    expect(posRes.status).toBe(201);
    createdPositionIds.push(posRes.json.data.id as string);
    const userId = randomUUID();
    const memberId = randomUUID();
    createdUserIds.push(userId);
    createdMemberIds.push(memberId);
    const account = `qft.flr.${stamp}@demo.local`;
    await tenantPrisma.runtime.userAccount.create({
      data: {
        id: userId,
        username: account,
        realName: '无底权限',
        phoneEncrypted: `enc-${userId}`,
        phoneHash: `ph-${userId}`,
        phoneMasked: '138****5858',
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
          displayName: '无底权限',
          userNumber: `QFTFLR${stamp}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: DEMO_IDS.storePudong,
          positionId: posRes.json.data.id,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const login = await req('POST', '/api/v1/auth/login', {
      body: { account, password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    const storeToken = login.json.data.tokens.accessToken as string;
    const storeDetail = await req('GET', `/api/v1/housings/${housingId}`, { token: storeToken });
    expect(storeDetail.status).toBe(200);
    expect(storeDetail.json.data.rooms[0].ownerFloorPrice).toBeNull();
  });

  it('STORE room handler is not treated as butler for floor price on housing, room, and classic bundle', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-RB-${stamp}`,
        doorNumber: `RB-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3200.00',
        landlordNature: 'PERSONAL',
        landlordName: '房间经办',
        landlordPhone: '13800139591',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3200.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    const roomId = reg.json.data.rooms[0].id as string;
    createdHousingIds.push(housingId);
    createdRoomIds.push(roomId);
    const slice = {
      landlordFields: {
        landlordName: true,
        landlordPhone: true,
        purchasePrice: false,
        houseDeposit: true,
      },
      tenantFields: {
        tenantName: true,
        tenantPhone: true,
        leasePrice: true,
        tenantDeposit: true,
        assistantName: true,
      },
      creatorSelfBypass: false,
      salesmanSelfBypass: false,
      butlerSelfBypass: true,
    };
    const posRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `QFT-RB-${stamp}`,
        roleName: `房间经办-${stamp}`,
        dataRange: 'STORE',
        viewHousingDataMode: 1,
        authCodes: ['lease:housing:view'],
        fieldMaskingConfig: { viewHouseJoePrice: true, viewHouseDepositMoney: true },
        corePermissions: { WHOLE: slice, JOINT: slice, CENTRALIZED: slice },
        visibleRangePolicy: {
          viewRefineDataMode: 1,
          primaryScopeMode: 'ALL',
          canSeeCityIds: [],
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
    expect(posRes.status).toBe(201);
    createdPositionIds.push(posRes.json.data.id as string);
    const userId = randomUUID();
    const memberId = randomUUID();
    createdUserIds.push(userId);
    createdMemberIds.push(memberId);
    const account = `qft.rb.${stamp}@demo.local`;
    await tenantPrisma.runtime.userAccount.create({
      data: {
        id: userId,
        username: account,
        realName: '房间经办',
        phoneEncrypted: `enc-${userId}`,
        phoneHash: `ph-${userId}`,
        phoneMasked: '138****5959',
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
          displayName: '房间经办',
          userNumber: `QFTRB${stamp}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: DEMO_IDS.storePudong,
          positionId: posRes.json.data.id,
          employmentStatus: 'ACTIVE',
        },
      });
      await tx.room.update({
        where: { id: roomId },
        data: {
          roomButlerMemberId: memberId,
          butlerMemberId: null,
          salesmanMemberId: DEMO_IDS.memberAlphaAgent,
          creatorMemberId: DEMO_IDS.memberAlphaAgent,
          ownerFloorPrice: '2900.00',
        },
      });
      await tx.housing.update({
        where: { id: housingId },
        data: {
          butlerMemberId: null,
          salesmanMemberId: DEMO_IDS.memberAlphaAgent,
          creatorMemberId: DEMO_IDS.memberAlphaAgent,
          ownerFloorPrice: '2900.00',
        },
      });
    });
    const login = await req('POST', '/api/v1/auth/login', {
      body: { account, password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.status).toBe(200);
    const token = login.json.data.tokens.accessToken as string;
    const housing = await req('GET', `/api/v1/housings/${housingId}`, { token });
    const room = await req('GET', `/api/v1/rooms/${roomId}`, { token });
    const bundle = await req('GET', `/api/v1/housings/${housingId}/classic-bundle`, { token });
    expect(housing.status).toBe(200);
    expect(room.status).toBe(200);
    expect(bundle.status).toBe(200);
    expect(housing.json.data.rooms[0].ownerFloorPrice).toBeNull();
    expect(room.json.data.ownerFloorPrice).toBeNull();
    expect(bundle.json.data.rooms[0].ownerFloorPrice).toBeNull();
  });

  it('unparseable irregular payCount is rejected instead of falling back to the row index', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-PC-${stamp}`,
        doorNumber: `PC-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '期次解析',
        landlordPhone: '13800139592',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: -1,
        irregularPayList: [
          {
            payCount: 1,
            startDate: '2027-01-01',
            endDate: '2027-06-30',
            dueDate: '2027-01-01',
            stageAmount: '18000.00',
          },
          {
            payCount: 2,
            startDate: '2027-07-01',
            endDate: '2027-12-31',
            dueDate: '2027-07-01',
            stageAmount: '18000.00',
          },
        ],
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    createdHousingIds.push(housingId);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
        select: { id: true },
      });
      await tx.contractTreaty.update({
        where: { id: lc!.id },
        data: {
          irregularPayConfig: [
            {
              payCount: '2x',
              startDate: '2027-01-01',
              endDate: '2027-06-30',
              dueDate: '2027-01-01',
              netPayableOrReceivable: '21000.00',
            },
          ] as Prisma.InputJsonValue,
        },
      });
    });
    const detail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    const remake = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: { version: detail.json.data.version, needRemakeBill: true, paymentMethod: -1 },
    });
    expect(remake.status).toBe(400);
    expect(String(remake.json.error?.message ?? '')).toMatch(/payCount/);
  });

  it('landlord remark-only edit without irregular config and needRemakeBill false succeeds', async () => {
    const stamp = Date.now().toString().slice(-6);
    const reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `QFT-RMK-${stamp}`,
        doorNumber: `RMK-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '备注测试房东',
        landlordPhone: '13800139450',
        hostingStartTime: '2027-01-01',
        hostingEndTime: '2028-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: -1,
        irregularPayList: [
          {
            payCount: 1,
            startDate: '2027-01-01',
            endDate: '2027-06-30',
            dueDate: '2027-01-01',
            stageAmount: '21000.00',
          },
          {
            payCount: 2,
            startDate: '2027-07-01',
            endDate: '2028-12-31',
            dueDate: '2027-07-01',
            stageAmount: '18000.00',
          },
        ],
      },
    });
    expect(reg.status).toBe(201);
    const housingId = reg.json.data.id as string;
    createdHousingIds.push(housingId);

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, deletedAt: null, rentType: 'LANDLORD_PAYABLE' },
        select: { id: true },
      });
      expect(lc).toBeTruthy();
      await tx.contractTreaty.update({
        where: { id: lc!.id },
        data: { irregularPayConfig: [] },
      });
    });

    const detail = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(detail.status).toBe(200);

    const patch = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: detail.json.data.version,
        internalRemark: `仅备注-${stamp}`,
        needRemakeBill: false,
      },
    });
    expect(patch.status).toBe(200);

    const after = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(after.status).toBe(200);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const housing = await tx.housing.findFirst({
        where: { id: housingId, deletedAt: null },
        select: { internalRemark: true },
      });
      expect(housing?.internalRemark).toBe(`仅备注-${stamp}`);
      const lc = await tx.contractTreaty.findFirst({
        where: { housingId, deletedAt: null, rentType: 'LANDLORD_PAYABLE' },
        select: { irregularPayConfig: true },
      });
      const cfg = lc?.irregularPayConfig;
      expect(cfg == null || (Array.isArray(cfg) && cfg.length === 0)).toBe(true);
    });
  });
});
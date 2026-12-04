import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import * as XLSX from 'xlsx';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword, maskPhone } from '@mengine/domain-rules';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

function requireE2ESeedPassword(): string {
  const value = process.env.E2E_SEED_PASSWORD;
  if (!value) throw new Error('E2E_SEED_PASSWORD must be set for landlord-contract-list-qft.spec.ts');
  return value;
}

const SEED_PASSWORD = requireE2ESeedPassword();
const TENANT_MONEY = '1500.00';
const LANDLORD_MONEY = '1000.00';
const LANDLORD_DEPOSIT = '2000.00';
const HIDDEN_MONEY = '***';
const HIDDEN_PHONE = '***********';

describe('全房通房东合同列表', () => {
  let app: NestFastifyApplication;
  let tenantPrisma: TenantPrismaService;
  let adminToken = '';
  let betaToken = '';
  let storeA = '';
  let storeB = '';
  let r2Token = '';
  let r3Token = '';
  let r4Token = '';
  let r4MemberId = '';
  let r6Token = '';
  let r7Token = '';
  let r8Token = '';
  let asymToken = '';
  let landlordId = '';
  let landlordName = '';
  let secondLandlordName = '';
  let pendingLandlordName = '';
  let landlordPhone = '';
  let landlordPhone2 = '';
  let landlordDoor = '';
  let tenantMoneyId = '';
  let tenantPhone = '';
  let tenantBlastIds: string[] = [];
  let tenantBlastExpectedOrder: string[] = [];
  let tenantBlastNameOrder: string[] = [];
  let landlordStoreBId = '';
  let landlordId2 = '';
  let landlordPendingId = '';
  const sortLandlordIds: string[] = [];
  let r6MaskToken = '';
  const salesmanName = '测试-勿用 业务员';

  const createdPositionIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdMemberIds: string[] = [];
  const createdHousingIds: string[] = [];
  const createdRoomIds: string[] = [];
  const createdContractIds: string[] = [];

  async function req(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    opts?: { token?: string; body?: unknown },
  ) {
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
    const json = text ? JSON.parse(text) : null;
    return { status: res.statusCode, json };
  }

  function expectOk(res: { status: number; json: unknown }, status: number) {
    expect({ status: res.status, body: res.json }).toMatchObject({ status });
  }

  async function list(token: string, rentType: 'LANDLORD_PAYABLE' | 'TENANT_RECEIVABLE', query: Record<string, string>) {
    const params = new URLSearchParams({ rentType, pageSize: '100', ...query });
    return req('GET', `/api/v1/contracts?${params.toString()}`, { token });
  }

  async function mint(input: {
    suffix: string;
    dataRange: 'SELF' | 'STORE' | 'COMPANY';
    storeId: string;
    authCodes: string[];
    flags: Record<string, boolean>;
    displayName: string;
  }) {
    const stamp = Date.now().toString().slice(-8);
    const posRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `LCL-${input.suffix}-${stamp}`,
        roleName: `测试-勿用 ${input.suffix}`,
        dataRange: input.dataRange,
        viewHousingDataMode: 1,
        authCodes: input.authCodes,
        fieldMaskingConfig: input.flags,
        corePermissions: {
          WHOLE: {
            landlordFields: {
              landlordName: true,
              landlordPhone: true,
              purchasePrice: input.flags.viewHouseJoePrice !== false,
              houseDeposit: input.flags.viewHouseDepositMoney !== false,
            },
            tenantFields: {
              tenantName: true,
              tenantPhone: true,
              leasePrice: input.flags.viewLeasePrice !== false,
              tenantDeposit: input.flags.viewTenantsDepositMoney !== false,
              salesmanName: true,
              startDate: true,
              endDate: true,
            },
            creatorSelfBypass: false,
            salesmanSelfBypass: false,
            butlerSelfBypass: false,
          },
          JOINT: { landlordFields: {}, tenantFields: {} },
          CENTRALIZED: { landlordFields: {}, tenantFields: {} },
        },
        visibleRangePolicy: {
          viewRefineDataMode: 1,
          primaryScopeMode: 'ALL',
          canSeeCityIds: [],
          canSeeStoreIds: [input.storeId],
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
    expectOk(posRes, 201);
    createdPositionIds.push(posRes.json.data.id as string);
    const userId = randomUUID();
    const memberId = randomUUID();
    createdUserIds.push(userId);
    createdMemberIds.push(memberId);
    const username = `lcl.${input.suffix}.${stamp}@demo.local`;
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
          userNumber: `L${input.suffix}${stamp}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: input.storeId,
          positionId: posRes.json.data.id,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: username, password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expectOk(login, 200);
    return { token: login.json.data.tokens.accessToken as string, memberId };
  }

  async function registerLandlord(storeId: string, tag: string, salesmanMemberId?: string) {
    const res = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `测试-勿用-LD-${tag}`,
        doorNumber: `测试-勿用-门牌-${tag}`,
        roomCount: 1,
        defaultPricingAmount: LANDLORD_MONEY,
        landlordNature: 'PERSONAL',
        landlordName: `测试-勿用 房东${tag}`,
        landlordPhone: `1389000${tag.slice(-4).padStart(4, '0')}`.slice(0, 11),
        hostingStartTime: '2026-11-27',
        hostingEndTime: '2027-11-26',
        joePrice: LANDLORD_MONEY,
        depositMoney: LANDLORD_DEPOSIT,
        paymentMethod: 1,
        ...(salesmanMemberId ? { salesmanMemberId } : {}),
      },
    });
    expectOk(res, 201);
    createdHousingIds.push(res.json.data.id as string);
    const contractId = res.json.data.landlordContractId as string;
    createdContractIds.push(contractId);
    const roomId = res.json.data.rooms?.[0]?.id as string | undefined;
    if (roomId) createdRoomIds.push(roomId);
    return {
      housingId: res.json.data.id as string,
      contractId,
      doorNumber: `测试-勿用-门牌-${tag}`,
      landlordName: `测试-勿用 房东${tag}`,
      landlordPhone: `1389000${tag.slice(-4).padStart(4, '0')}`.slice(0, 11),
    };
  }

  async function registerTenant(storeId: string, tag: string) {
    const housing = await req('POST', '/api/v1/housings', {
      token: adminToken,
      body: {
        storeId,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        houseCode: `测试-勿用-TN-${tag}`,
        doorNumber: `测试-勿用-TN门牌-${tag}`,
        huxing: '1室1厅',
        roomCount: 1,
        defaultPricingAmount: TENANT_MONEY,
      },
    });
    expectOk(housing, 201);
    const housingId = housing.json.data.id as string;
    createdHousingIds.push(housingId);
    const detail = await req('GET', `/api/v1/housings/${housingId}`, { token: adminToken });
    expectOk(detail, 200);
    const roomId = detail.json.data.rooms[0].id as string;
    createdRoomIds.push(roomId);
    const phone = `1388000${tag.slice(-4).padStart(4, '0')}`.slice(0, 11);
    const tenant = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: {
        roomId,
        housingId,
        businessType: 'WHOLE',
        tenantNature: 'PERSONAL',
        name: `测试-勿用 租客${tag}`,
        phone,
        leaseStarttime: '2026-11-27',
        leaseEndtime: '2027-11-26',
        leasePrice: TENANT_MONEY,
        depositMoney: TENANT_MONEY,
        paymentMethod: 1,
      },
    });
    expectOk(tenant, 201);
    createdContractIds.push(tenant.json.data.id as string);
    return { id: tenant.json.data.id as string, phone };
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

    const adminLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expectOk(adminLogin, 200);
    adminToken = adminLogin.json.data.tokens.accessToken;
    const betaLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyBeta },
    });
    expectOk(betaLogin, 200);
    betaToken = betaLogin.json.data.tokens.accessToken;

    await req('PUT', '/api/v1/auth/work-context', { token: adminToken, body: { mode: 'COMPANY' } });

    const stamp = Date.now().toString().slice(-8);
    const storeARes = await req('POST', '/api/v1/org/stores', {
      token: adminToken,
      body: { cityId: DEMO_IDS.cityShanghai, storeCode: `LCLA${stamp}`, storeName: '测试-勿用 门店A', isHeadquarters: false },
    });
    expectOk(storeARes, 201);
    storeA = storeARes.json.data.id as string;
    const storeBRes = await req('POST', '/api/v1/org/stores', {
      token: adminToken,
      body: { cityId: DEMO_IDS.cityShanghai, storeCode: `LCLB${stamp}`, storeName: '测试-勿用 门店B', isHeadquarters: false },
    });
    expectOk(storeBRes, 201);
    storeB = storeBRes.json.data.id as string;

    const viewFlags = {
      viewTenantsName: true,
      viewTenantsPhone: true,
      viewLeasePrice: true,
      viewTenantsDepositMoney: true,
      viewHouseName: true,
      viewHousePhone: true,
      viewHouseJoePrice: true,
      viewHouseDepositMoney: true,
      viewTenantsSalesmanName: true,
      viewLeaseStarttime: true,
      viewLeaseEndtime: true,
    };
    const contractView = ['contract:treaty:view', 'finance:bill:view'];

    r2Token = (await mint({ suffix: 'R2', dataRange: 'COMPANY', storeId: storeA, authCodes: contractView, flags: viewFlags, displayName: '测试-勿用 财务' })).token;
    r3Token = (await mint({ suffix: 'R3', dataRange: 'STORE', storeId: storeA, authCodes: contractView, flags: viewFlags, displayName: '测试-勿用 店长' })).token;
    const r4 = await mint({
      suffix: 'R4',
      dataRange: 'SELF',
      storeId: storeA,
      authCodes: contractView,
      flags: viewFlags,
      displayName: salesmanName,
    });
    r4Token = r4.token;
    r4MemberId = r4.memberId;
    r6Token = (await mint({
      suffix: 'R6',
      dataRange: 'STORE',
      storeId: storeA,
      authCodes: contractView,
      flags: { ...viewFlags, viewHouseJoePrice: false, viewHouseDepositMoney: false },
      displayName: '测试-勿用 无金额',
    })).token;
    r7Token = (await mint({ suffix: 'R7', dataRange: 'COMPANY', storeId: storeA, authCodes: ['lease:housing:view'], flags: viewFlags, displayName: '测试-勿用 无模块' })).token;
    r8Token = (await mint({ suffix: 'R8', dataRange: 'STORE', storeId: storeB, authCodes: contractView, flags: viewFlags, displayName: '测试-勿用 他店' })).token;
    const asym = await mint({
      suffix: 'ASY',
      dataRange: 'STORE',
      storeId: storeA,
      authCodes: contractView,
      flags: { ...viewFlags, viewHouseJoePrice: false, viewHouseDepositMoney: false, viewLeasePrice: true, viewTenantsDepositMoney: true },
      displayName: '测试-勿用 不对称',
    });
    asymToken = asym.token;

    const primary = await registerLandlord(storeA, stamp, r4MemberId);
    landlordId = primary.contractId;
    landlordName = primary.landlordName;
    landlordPhone = primary.landlordPhone;
    landlordDoor = primary.doorNumber;
    const second = await registerLandlord(storeA, `${stamp}2`);
    landlordId2 = second.contractId;
    secondLandlordName = second.landlordName;
    landlordPhone2 = second.landlordPhone;

    const storeBLd = await registerLandlord(storeB, `B${stamp}`);
    landlordStoreBId = storeBLd.contractId;

    const tenantRow = await registerTenant(storeA, stamp);
    tenantMoneyId = tenantRow.id;
    tenantPhone = tenantRow.phone;

    // With six tied rows, the database's incidental order is less likely to match id desc.
    const blastTags = ['TB1', 'TB2', 'TB3', 'TB4', 'TB5', 'TB6', 'TB7', 'TB8'] as const;
    const blastRows: Array<{ id: string; tag: (typeof blastTags)[number]; at: Date }> = [];
    for (const tag of blastTags) {
      const row = await registerTenant(storeA, `${stamp}${tag}`);
      blastRows.push({
        id: row.id,
        tag,
        at: new Date(
          tag === 'TB1'
            ? '2026-11-10T12:00:00.000Z'
            : tag === 'TB2'
              ? '2026-11-15T12:00:00.000Z'
              : '2026-11-16T12:00:00.000Z',
        ),
      });
    }
    tenantBlastIds = blastRows.map((row) => row.id);
    const expectedBlast = [...blastRows].sort((a, b) => {
      const byTime = b.at.getTime() - a.at.getTime();
      return byTime !== 0 ? byTime : b.id.localeCompare(a.id);
    });
    tenantBlastExpectedOrder = expectedBlast.map((row) => row.id);
    tenantBlastNameOrder = expectedBlast.map((row) => `测试-勿用 租客${stamp}${row.tag}`);

    for (let i = 0; i < 6; i += 1) {
      const batch = await registerLandlord(storeA, `S${stamp}${i}`);
      sortLandlordIds.push(batch.contractId);
    }
    const pending = await registerLandlord(storeA, `P${stamp}`);
    landlordPendingId = pending.contractId;
    pendingLandlordName = pending.landlordName;

    r6MaskToken = (
      await mint({
        suffix: 'R6M',
        dataRange: 'STORE',
        storeId: storeA,
        authCodes: ['contract:treaty:view', 'finance:bill:view'],
        flags: {
          ...viewFlags,
          viewHouseName: false,
          viewHousePhone: false,
          viewHouseJoePrice: true,
          viewHouseDepositMoney: true,
        },
        displayName: '测试-勿用 无房东名电话',
      })
    ).token;

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.contractTreaty.update({
        where: { id: landlordId },
        data: { salesmanMemberId: r4MemberId, creatorMemberId: r4MemberId, contractCategory: 'TWO_PARTY', contractKind: 'LEASE' },
      });
      await tx.contractTreaty.update({
        where: { id: landlordId2 },
        data: { contractCategory: 'THREE_PARTY', contractKind: 'NON_LEASE' },
      });
      await tx.room.updateMany({
        where: { housingId: primary.housingId },
        data: { salesmanMemberId: r4MemberId },
      });
      const sameDate = new Date('2026-11-20T08:00:00.000Z');
      await tx.contractTreaty.updateMany({
        where: { id: { in: [...sortLandlordIds, landlordId, landlordId2] } },
        data: { createdAt: sameDate },
      });
      await tx.contractTreaty.update({
        where: { id: landlordPendingId },
        data: { contractStatus: 'TO_BE_SIGNED', signStatus: 'PENDING_SIGN' },
      });
      const tieEnd = new Date('2028-06-15T00:00:00.000Z');
      await tx.contractTreaty.updateMany({
        where: { id: { in: sortLandlordIds.slice(0, 3) } },
        data: { contractEnd: tieEnd },
      });
      for (const row of blastRows) {
        await tx.contractTreaty.update({
          where: { id: row.id },
          data: { createdAt: row.at },
        });
      }
      await tx.contractTreaty.update({
        where: { id: tenantMoneyId },
        data: { createdAt: new Date('2026-11-09T08:00:00.000Z') },
      });
    });
  });

  afterAll(async () => {
    if (tenantPrisma) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        if (createdContractIds.length > 0) {
          await tx.financeBill.updateMany({
            where: { contractId: { in: createdContractIds } },
            data: { deletedAt: new Date() },
          });
          await tx.contractRentStage.deleteMany({ where: { contractId: { in: createdContractIds } } });
          await tx.contractTreaty.updateMany({
            where: { id: { in: createdContractIds } },
            data: { salesmanMemberId: null, deletedAt: new Date() },
          });
        }
        if (createdRoomIds.length > 0) {
          await tx.room.updateMany({
            where: { id: { in: createdRoomIds } },
            data: { salesmanMemberId: null, deletedAt: new Date() },
          });
        }
        if (createdHousingIds.length > 0) {
          await tx.housing.updateMany({ where: { id: { in: createdHousingIds } }, data: { deletedAt: new Date() } });
        }
        const storeIds = [storeA, storeB].filter(Boolean);
        if (storeIds.length > 0) {
          await tx.storeFront.updateMany({ where: { id: { in: storeIds } }, data: { deletedAt: new Date() } });
        }
        if (createdMemberIds.length > 0) await tx.companyMember.deleteMany({ where: { id: { in: createdMemberIds } } });
        if (createdPositionIds.length > 0) await tx.positionRole.deleteMany({ where: { id: { in: createdPositionIds } } });
      });
      if (createdUserIds.length > 0) {
        await tenantPrisma.runtime.userAccount.deleteMany({ where: { id: { in: createdUserIds } } });
      }
    }
    await app?.close();
  });

  it('R2 公司财务可见全公司房东合同金额', async () => {
    const res = await list(r2Token, 'LANDLORD_PAYABLE', { keyword: landlordDoor });
    expectOk(res, 200);
    const item = res.json.data.find((row: { id: string }) => row.id === landlordId);
    expect(item?.rentPrice).toBe(LANDLORD_MONEY);
    expect(item?.depositMoney).toBe(LANDLORD_DEPOSIT);
    expect(item?.isUploaded).toBe(false);
  });

  it('R1 超管可见房东合同全部金额字段', async () => {
    const res = await list(adminToken, 'LANDLORD_PAYABLE', { keyword: landlordDoor });
    expectOk(res, 200);
    const item = res.json.data.find((row: { id: string }) => row.id === landlordId);
    expect(item?.rentPrice).toBe(LANDLORD_MONEY);
    expect(item?.depositMoney).toBe(LANDLORD_DEPOSIT);
  });

  it('R6 无房东姓名电话权限时列表掩码', async () => {
    const res = await list(r6MaskToken, 'LANDLORD_PAYABLE', { keyword: landlordDoor });
    expectOk(res, 200);
    const item = res.json.data.find((row: { id: string }) => row.id === landlordId);
    expect(item?.counterpartyPhoneMasked).toBe(HIDDEN_PHONE);
    expect(item?.counterpartyNameSnapshot).toBe(`${landlordName[0]}${'*'.repeat(landlordName.length - 1)}`);
    const exp = await app.inject({
      method: 'GET',
      url: `/api/v1/contracts/export?rentType=LANDLORD_PAYABLE&keyword=${encodeURIComponent(landlordDoor)}`,
      headers: { authorization: `Bearer ${r6MaskToken}` },
    });
    expect(exp.statusCode).toBe(200);
    const wb = XLSX.read(exp.rawPayload, { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets[wb.SheetNames[0]!]!, { header: 1, raw: false });
    const headers = rows[0] ?? [];
    const phoneIdx = headers.findIndex((h) => h === '房东电话');
    expect(phoneIdx).toBeGreaterThanOrEqual(0);
    expect(rows[1]?.[phoneIdx]).toBe(HIDDEN_PHONE);
  });

  it('R6 无房东租金押金权限时列表与导出均为 ***', async () => {
    const res = await list(r6Token, 'LANDLORD_PAYABLE', { keyword: landlordDoor });
    expectOk(res, 200);
    const item = res.json.data.find((row: { id: string }) => row.id === landlordId);
    expect(item?.rentPrice).toBe(HIDDEN_MONEY);
    expect(item?.depositMoney).toBe(HIDDEN_MONEY);
    const detail = await req('GET', `/api/v1/contracts/${landlordId}`, { token: r6Token });
    expectOk(detail, 200);
    expect(detail.json.data.rentPrice).toBeNull();
    expect(detail.json.data.depositMoney).toBeNull();
    const exp = await app.inject({
      method: 'GET',
      url: `/api/v1/contracts/export?rentType=LANDLORD_PAYABLE&keyword=${encodeURIComponent(landlordDoor)}`,
      headers: { authorization: `Bearer ${r6Token}` },
    });
    expect(exp.statusCode).toBe(200);
    const wb = XLSX.read(exp.rawPayload, { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets[wb.SheetNames[0]!]!, { header: 1, raw: false });
    const headers = rows[0] ?? [];
    const rentIdx = headers.findIndex((h) => h === '租金');
    const depIdx = headers.findIndex((h) => h === '押金');
    expect(rentIdx).toBeGreaterThanOrEqual(0);
    expect(rows[1]?.[rentIdx]).toBe(HIDDEN_MONEY);
    expect(rows[1]?.[depIdx]).toBe(HIDDEN_MONEY);
  });

  it('不对称权限：有租客租金无房东租金', async () => {
    const tenant = await list(asymToken, 'TENANT_RECEIVABLE', {});
    expectOk(tenant, 200);
    const tenantRow = tenant.json.data.find((row: { id: string }) => row.id === tenantMoneyId);
    expect(tenantRow?.rentPrice).toBe(TENANT_MONEY);
    const landlord = await list(asymToken, 'LANDLORD_PAYABLE', { keyword: landlordDoor });
    expectOk(landlord, 200);
    const landlordRow = landlord.json.data.find((row: { id: string }) => row.id === landlordId);
    expect(landlordRow?.rentPrice).toBe(HIDDEN_MONEY);
    expect(landlordRow?.depositMoney).toBe(HIDDEN_MONEY);
  });

  it('tabStatus 合约中命中在租合同、排除待签字，且枚举拒绝将搬入', async () => {
    const res = await list(adminToken, 'LANDLORD_PAYABLE', { tabStatus: '合约中' });
    expectOk(res, 200);
    expect(res.json.data.some((row: { id: string }) => row.id === landlordId)).toBe(true);
    expect(res.json.data.some((row: { id: string }) => row.id === landlordPendingId)).toBe(false);
    const pendingTab = await list(adminToken, 'LANDLORD_PAYABLE', { tabStatus: '待签字' });
    expectOk(pendingTab, 200);
    expect(pendingTab.json.data.some((row: { id: string }) => row.id === landlordPendingId)).toBe(true);
    const moved = await list(adminToken, 'LANDLORD_PAYABLE', { tabStatus: '将搬入' });
    expect(moved.status).toBe(400);
  });

  it('综合查询：无电话权限时完整电话不得命中', async () => {
    const blindPhone = await mint({
      suffix: 'PH',
      dataRange: 'STORE',
      storeId: storeA,
      authCodes: ['contract:treaty:view'],
      flags: {
        viewTenantsName: true,
        viewTenantsPhone: true,
        viewHouseName: true,
        viewHousePhone: false,
        viewHouseJoePrice: true,
        viewHouseDepositMoney: true,
        viewLeasePrice: true,
        viewTenantsDepositMoney: true,
        viewTenantsSalesmanName: true,
        viewLeaseStarttime: true,
        viewLeaseEndtime: true,
      },
      displayName: '测试-勿用 无房东电话',
    });
    const hit = await list(blindPhone.token, 'LANDLORD_PAYABLE', { keyword: landlordPhone });
    expectOk(hit, 200);
    expect(hit.json.data.some((row: { id: string }) => row.id === landlordId)).toBe(false);
  });

  it('综合查询：有权角色用完整 11 位电话命中房东合同', async () => {
    const adminHit = await list(adminToken, 'LANDLORD_PAYABLE', { keyword: landlordPhone });
    expectOk(adminHit, 200);
    expect(adminHit.json.data.some((row: { id: string }) => row.id === landlordId)).toBe(true);
    const storeHit = await list(r3Token, 'LANDLORD_PAYABLE', { keyword: landlordPhone });
    expectOk(storeHit, 200);
    expect(storeHit.json.data.some((row: { id: string }) => row.id === landlordId)).toBe(true);
    const selfHit = await list(r4Token, 'LANDLORD_PAYABLE', { keyword: landlordPhone });
    expectOk(selfHit, 200);
    expect(selfHit.json.data.some((row: { id: string }) => row.id === landlordId)).toBe(true);
    const otherPhone = await list(r4Token, 'LANDLORD_PAYABLE', { keyword: landlordPhone2 });
    expectOk(otherPhone, 200);
    expect(otherPhone.json.data.some((row: { id: string }) => row.id === landlordId2)).toBe(false);
  });

  it('综合查询：无姓名权限时完整姓名不得命中', async () => {
    const blind = await mint({
      suffix: 'NM',
      dataRange: 'STORE',
      storeId: storeA,
      authCodes: ['contract:treaty:view'],
      flags: {
        viewTenantsName: true,
        viewTenantsPhone: true,
        viewHouseName: false,
        viewHousePhone: true,
        viewHouseJoePrice: true,
        viewHouseDepositMoney: true,
        viewLeasePrice: true,
        viewTenantsDepositMoney: true,
        viewTenantsSalesmanName: true,
        viewLeaseStarttime: true,
        viewLeaseEndtime: true,
      },
      displayName: '测试-勿用 无房东名',
    });
    const hit = await list(blind.token, 'LANDLORD_PAYABLE', { keyword: landlordName });
    expectOk(hit, 200);
    expect(hit.json.data.some((row: { id: string }) => row.id === landlordId)).toBe(false);
    const doorHit = await list(blind.token, 'LANDLORD_PAYABLE', { keyword: landlordDoor });
    expectOk(doorHit, 200);
    expect(doorHit.json.data.some((row: { id: string }) => row.id === landlordId)).toBe(true);
  });

  it('综合查询：业务员姓名命中房东合同', async () => {
    const hit = await list(adminToken, 'LANDLORD_PAYABLE', { keyword: salesmanName });
    expectOk(hit, 200);
    expect(hit.json.data.some((row: { id: string }) => row.id === landlordId)).toBe(true);
  });

  it('R3 本店可见、他店 storeId 403；R8 他店列表不出现本店合同', async () => {
    const own = await list(r3Token, 'LANDLORD_PAYABLE', { keyword: landlordDoor });
    expectOk(own, 200);
    expect(own.json.data.some((row: { id: string }) => row.id === landlordId)).toBe(true);
    const forbid = await list(r3Token, 'LANDLORD_PAYABLE', { storeId: storeB });
    expect(forbid.status).toBe(403);
    const foreign = await list(r8Token, 'LANDLORD_PAYABLE', { keyword: landlordDoor });
    expectOk(foreign, 200);
    expect(foreign.json.data.some((row: { id: string }) => row.id === landlordId)).toBe(false);
    const storeBOwn = await list(r8Token, 'LANDLORD_PAYABLE', {});
    expectOk(storeBOwn, 200);
    expect(storeBOwn.json.data.some((row: { id: string }) => row.id === landlordStoreBId)).toBe(true);
    expect(storeBOwn.json.data.some((row: { id: string }) => row.id === landlordId)).toBe(false);
  });

  it('R4 业务员 SELF 只看自己名下房东合同', async () => {
    const res = await list(r4Token, 'LANDLORD_PAYABLE', {});
    expectOk(res, 200);
    const ownCount = res.json.data.filter((row: { id: string }) => row.id === landlordId).length;
    const otherCount = res.json.data.filter((row: { id: string }) => row.id === landlordId2).length;
    expect(ownCount).toBe(1);
    expect(otherCount).toBe(0);
  });

  it('R7 无 CONTRACT_TREATY_VIEW 时列表 403', async () => {
    const res = await list(r7Token, 'LANDLORD_PAYABLE', {});
    expect(res.status).toBe(403);
    const counts = await req('GET', '/api/v1/contracts/summary-counts?rentType=LANDLORD_PAYABLE', { token: r7Token });
    expect(counts.status).toBe(403);
  });

  it('R9 他公司管理员读不到本公司房东合同', async () => {
    const res = await list(betaToken, 'LANDLORD_PAYABLE', {});
    expectOk(res, 200);
    expect(res.json.data.some((row: { id: string }) => row.id === landlordId)).toBe(false);
  });

  it('列表相同 createdAt 时六条房东合同按 id desc 稳定排序', async () => {
    const res = await list(adminToken, 'LANDLORD_PAYABLE', { storeId: storeA, pageSize: '200' });
    expectOk(res, 200);
    const order = res.json.data.filter((row: { id: string }) => sortLandlordIds.includes(row.id)).map((row: { id: string }) => row.id);
    const expected = [...sortLandlordIds].sort((a, b) => b.localeCompare(a));
    expect(order).toEqual(expected);
    expect(order).toHaveLength(6);
  });

  it('相同 contractEnd 时 expireSort asc/desc 在 id 次级键上稳定', async () => {
    const tieIds = sortLandlordIds.slice(0, 3);
    const asc = await list(adminToken, 'LANDLORD_PAYABLE', { storeId: storeA, expireSort: 'asc', pageSize: '200' });
    expectOk(asc, 200);
    const ascOrder = asc.json.data.filter((row: { id: string }) => tieIds.includes(row.id)).map((row: { id: string }) => row.id);
    expect(ascOrder).toEqual([...tieIds].sort((a, b) => b.localeCompare(a)));
    const desc = await list(adminToken, 'LANDLORD_PAYABLE', { storeId: storeA, expireSort: 'desc', pageSize: '200' });
    expectOk(desc, 200);
    const descOrder = desc.json.data.filter((row: { id: string }) => tieIds.includes(row.id)).map((row: { id: string }) => row.id);
    expect(descOrder).toEqual([...tieIds].sort((a, b) => b.localeCompare(a)));
  });

  it('dateType=END 按合同结束过滤；START 与默认仍按合同开始', async () => {
    const range = { startDate: '2027-11-26', endDate: '2027-11-26' };
    const ended = await list(adminToken, 'LANDLORD_PAYABLE', { ...range, dateType: 'END' });
    expectOk(ended, 200);
    expect(ended.json.data.some((row: { id: string }) => row.id === landlordId)).toBe(true);
    const started = await list(adminToken, 'LANDLORD_PAYABLE', { ...range, dateType: 'START' });
    expectOk(started, 200);
    expect(started.json.data.some((row: { id: string }) => row.id === landlordId)).toBe(false);
    const defaultStart = await list(adminToken, 'LANDLORD_PAYABLE', range);
    expectOk(defaultStart, 200);
    expect(defaultStart.json.data.some((row: { id: string }) => row.id === landlordId)).toBe(false);
  });

  it('房东列表与实际 XLSX 逐合同对应种类；空值保留占位，合同类型仍按媒介', async () => {
    const result = await list(adminToken, 'LANDLORD_PAYABLE', { storeId: storeA });
    expectOk(result, 200);
    const exp = await app.inject({
      method: 'GET',
      url: `/api/v1/contracts/export?rentType=LANDLORD_PAYABLE&storeId=${storeA}`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(exp.statusCode).toBe(200);
    const wb = XLSX.read(exp.rawPayload, { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets[wb.SheetNames[0]!]!, { header: 1, raw: false });
    const headers = rows[0] ?? [];
    expect(headers).toHaveLength(15);
    for (const [id, name, category, kind, label] of [
      [landlordId, landlordName, 'TWO_PARTY', 'LEASE', '租赁合同'],
      [landlordId2, secondLandlordName, 'THREE_PARTY', 'NON_LEASE', '非租赁合同'],
      [landlordPendingId, pendingLandlordName, null, null, '待采集'],
    ] as const) {
      const dto = result.json.data.find((item: { id: string }) => item.id === id);
      expect(dto).toMatchObject({ contractCategory: category, contractKind: kind });
      const detail = await req('GET', `/api/v1/contracts/${id}`, { token: adminToken });
      expectOk(detail, 200);
      expect(detail.json.data).toMatchObject({ contractCategory: category, contractKind: kind });
      const matching = rows.slice(1).filter((row) => row[headers.indexOf('房东姓名')] === name);
      expect(matching).toHaveLength(1);
      expect(matching[0][headers.indexOf('合同种类')]).toBe(label);
      expect(matching[0][headers.indexOf('合同类型')]).toBe('电子合同');
    }
  });

  it('blast-radius：租客列表与导出 createdAt 倒序、平局 id desc（M3/M7）', async () => {
    const res = await list(adminToken, 'TENANT_RECEIVABLE', { storeId: storeA, pageSize: '100' });
    expectOk(res, 200);
    const orderInList = res.json.data
      .filter((row: { id: string }) => tenantBlastIds.includes(row.id))
      .map((row: { id: string }) => row.id);
    expect(orderInList).toEqual(tenantBlastExpectedOrder);

    const exportRes = await app.inject({
      method: 'GET',
      url: `/api/v1/contracts/export?rentType=TENANT_RECEIVABLE&storeId=${encodeURIComponent(storeA)}`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(exportRes.statusCode).toBe(200);
    const wb = XLSX.read(exportRes.rawPayload, { type: 'buffer' });
    const sheetRows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets[wb.SheetNames[0]!]!, { header: 1, raw: false });
    const headers = sheetRows[0] ?? [];
    const nameIdx = headers.findIndex((h) => h === '租客姓名');
    expect(nameIdx).toBeGreaterThanOrEqual(0);
    const namesInExport = sheetRows
      .slice(1)
      .map((row) => row[nameIdx])
      .filter((name): name is string => Boolean(name) && name.startsWith('测试-勿用 租客'));
    const blastNamesInExport = namesInExport.filter((name) => tenantBlastNameOrder.includes(name));
    expect(blastNamesInExport).toEqual(tenantBlastNameOrder);

    const item = res.json.data.find((row: { id: string }) => row.id === tenantMoneyId);
    expect(item).toMatchObject({
      rentPrice: TENANT_MONEY,
      depositMoney: TENANT_MONEY,
      rentType: 'TENANT_RECEIVABLE',
      counterpartyPhoneMasked: maskPhone(tenantPhone),
    });
  });
});

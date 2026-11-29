import 'reflect-metadata';
import path from 'node:path';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { toMoneyStr } from '@mengine/domain-rules';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { buildLandlordStagesQft } from '../src/modules/contract/contract.service';
import { applyLandlordQftPreview } from '../src/modules/property/property-registration.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const SEED_PASSWORD = process.env.E2E_SEED_PASSWORD;
if (!SEED_PASSWORD) throw new Error('E2E_SEED_PASSWORD must be set for qft-tenant-register-65.spec.ts');

const TEST_PREFIX = '测试-勿用';

// 测试内的 JSON 响应结构随断言展开，统一用 any 读取字段。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ApiResult = { status: number; json: any };

describe('第 5 批 6.5：登记租客余项（D01/D02）与房东期数一致性', () => {
  let app: NestFastifyApplication;
  let tenantPrisma: TenantPrismaService;
  let adminToken = '';
  let communityId = '';
  let seq = 0;
  const createdHousingIds: string[] = [];

  async function req(
    method: 'GET' | 'POST',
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
    return { status: res.statusCode, json: text ? JSON.parse(text) : {} };
  }

  function nextPhone(): string {
    seq += 1;
    return `1390002${String(seq).padStart(4, '0')}`;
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
        defaultPricingAmount: '1000.00',
      },
    });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const housingId = created.json.data?.id as string;
    const roomId = created.json.data?.rooms?.[0]?.id as string;
    createdHousingIds.push(housingId);
    return { housingId, roomId };
  }

  function sampleABody(room: { housingId: string; roomId: string }, giveDays: number, extra: Record<string, unknown> = {}) {
    return {
      rentType: 'TENANT_RECEIVABLE',
      businessType: 'WHOLE',
      housingId: room.housingId,
      roomId: room.roomId,
      leaseStarttime: '2026-12-01',
      leaseEndtime: '2027-11-30',
      leasePrice: '1000.00',
      depositMoney: '1000.00',
      paymentMethod: 3,
      beforePostpone: 'ADVANCE',
      advanceDay: 15,
      giveDays,
      addType: 0,
      priceUnit: 'PER_MONTH',
      applyEarnestDeduction: false,
      alignLandlord: false,
      tenantNature: 'PERSONAL',
      name: `${TEST_PREFIX} 租客${seq}`,
      phone: nextPhone(),
      ...extra,
    };
  }

  const expectedStages = [
    { payCount: 1, startDate: '2026-12-01', endDate: '2027-02-28', dueDate: '2026-12-01', grossRentAmount: '3000.00', stageTotalAmount: '3000.00' },
    { payCount: 2, startDate: '2027-03-01', endDate: '2027-05-31', dueDate: '2027-02-14', grossRentAmount: '3000.00', stageTotalAmount: '3000.00' },
    { payCount: 3, startDate: '2027-06-01', endDate: '2027-08-31', dueDate: '2027-05-17', grossRentAmount: '3000.00', stageTotalAmount: '3000.00' },
    { payCount: 4, startDate: '2027-09-01', endDate: '2027-11-30', dueDate: '2027-08-17', grossRentAmount: '3000.00', stageTotalAmount: '3000.00' },
  ];

  function dateOnly(value: Date | null | undefined): string {
    return value ? value.toISOString().slice(0, 10) : '';
  }

  function pickStages(stages: Array<Record<string, unknown>>) {
    return stages.map((s) => ({
      payCount: s.payCount,
      startDate: s.startDate,
      endDate: s.endDate,
      dueDate: s.dueDate,
      grossRentAmount: s.grossRentAmount ?? s.grossRent,
      stageTotalAmount: s.stageTotalAmount ?? s.netPayableOrReceivable,
    }));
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

    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.status, JSON.stringify(login.json)).toBe(200);
    adminToken = login.json.data?.tokens?.accessToken as string;

    const community = await req('POST', '/api/v1/properties/communities', {
      token: adminToken,
      body: {
        cityId: DEMO_IDS.cityShanghai,
        communityName: `${TEST_PREFIX} 登记租客余项小区-${Date.now().toString().slice(-6)}`,
        address: `${TEST_PREFIX} 示例路 2 号`,
      },
    });
    expect(community.status, JSON.stringify(community.json)).toBe(201);
    communityId = community.json.data?.id as string;
  });

  afterAll(async () => {
    if (createdHousingIds.length > 0) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.housing.updateMany({
          where: { id: { in: createdHousingIds } },
          data: { deletedAt: new Date() },
        });
      });
    }
    await app.close();
  });

  it.each([0, 15, 30])('D01 样例 A 赠送 %i 天：预览与落库逐行日期金额相同', async (giveDays) => {
    const room = await createRoom(`give-${giveDays}`);

    const preview = await req('POST', '/api/v1/contracts/preview-bills', {
      token: adminToken,
      body: sampleABody(room, giveDays),
    });
    expect(preview.status, JSON.stringify(preview.json)).toBe(200);
    expect(preview.json.data.depositBill).toEqual({
      name: '缴纳押金',
      startDate: '2026-12-01',
      endDate: '2027-11-30',
      dueDate: '2026-12-01',
      amount: '1000.00',
    });
    expect(pickStages(preview.json.data.stages)).toEqual(expectedStages);
    expect(preview.json.data.totalRentAmount).toBe('12000.00');
    expect(preview.json.data.depositAmount).toBe('1000.00');
    expect(preview.json.data.otherFeesTotal).toBe('0.00');
    expect(preview.json.data.totalAmount).toBe('13000.00');

    const created = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: sampleABody(room, giveDays),
    });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const contractId = created.json.data?.id as string;

    const bills = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.financeBill.findMany({
        where: { contractId, deletedAt: null },
        orderBy: [{ tradeDate: 'asc' }, { createdAt: 'asc' }],
      }),
    );
    const depositBill = bills.find((bill) => bill.billTerm === '押金');
    expect(toMoneyStr(depositBill!.receivableAmount)).toBe('1000.00');
    expect(dateOnly(depositBill?.billPeriodStart)).toBe('2026-12-01');
    expect(dateOnly(depositBill?.billPeriodEnd)).toBe('2027-11-30');
    expect(dateOnly(depositBill?.tradeDate)).toBe('2026-12-01');

    const rentBills = bills
      .filter((bill) => bill.billTerm !== '押金')
      .sort((a, b) => a.tradeDate.getTime() - b.tradeDate.getTime());
    expect(rentBills).toHaveLength(4);
    expect(rentBills.map((bill) => toMoneyStr(bill.receivableAmount))).toEqual([
      '3000.00',
      '3000.00',
      '3000.00',
      '3000.00',
    ]);
    expect(rentBills.map((bill) => dateOnly(bill.billPeriodStart))).toEqual([
      '2026-12-01',
      '2027-03-01',
      '2027-06-01',
      '2027-09-01',
    ]);
    expect(rentBills.map((bill) => dateOnly(bill.billPeriodEnd))).toEqual([
      '2027-02-28',
      '2027-05-31',
      '2027-08-31',
      '2027-11-30',
    ]);
    expect(rentBills.map((bill) => dateOnly(bill.tradeDate))).toEqual([
      '2026-12-01',
      '2027-02-14',
      '2027-05-17',
      '2027-08-17',
    ]);

    const stages = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.contractRentStage.findMany({ where: { contractId }, orderBy: { payCount: 'asc' } }),
    );
    expect(stages.map((s) => toMoneyStr(s.stageAmount))).toEqual([
      '3000.00',
      '3000.00',
      '3000.00',
      '3000.00',
    ]);
  });

  it('D02 登记租客全房通预览缺省提前 15 天；显式 5 天行为不变', async () => {
    const room = await createRoom('advance-default');
    const withoutAdvance = sampleABody(room, 0);
    delete (withoutAdvance as Record<string, unknown>).advanceDay;

    const fallback = await req('POST', '/api/v1/contracts/preview-bills', {
      token: adminToken,
      body: withoutAdvance,
    });
    expect(fallback.status, JSON.stringify(fallback.json)).toBe(200);
    expect(fallback.json.data.stages[1].dueDate).toBe('2027-02-14');

    const explicit = await req('POST', '/api/v1/contracts/preview-bills', {
      token: adminToken,
      body: sampleABody(room, 0, { advanceDay: 5 }),
    });
    expect(explicit.status, JSON.stringify(explicit.json)).toBe(200);
    expect(explicit.json.data.stages[1].dueDate).toBe('2027-02-24');
  });

  it('房东期数不一致：预览辅助函数拒绝，不回落旧账期', () => {
    const fakePreview = {
      stages: [
        { payCount: 1, startDate: '2026-01-01', endDate: '2026-06-30', dueDate: '2026-01-01' },
        { payCount: 2, startDate: '2026-07-01', endDate: '2026-12-31', dueDate: '2026-07-01' },
      ],
      totalRent: '12000.00',
      totalDeposit: '0.00',
      totalFreeRentDeduction: '0.00',
      totalRepairDeduction: '0.00',
      totalOtherAdd: '0.00',
      totalOtherDeduct: '0.00',
      totalPayable: '12000.00',
    } as unknown as Parameters<typeof applyLandlordQftPreview>[0];

    expect(() =>
      applyLandlordQftPreview(fakePreview, {
        trustType: 'LEASED_FROM_LANDLORD',
        hostingStartTime: '2026-01-01',
        hostingEndTime: '2026-12-31',
        joePrice: '1000.00',
        depositMoney: '0.00',
        paymentMethod: 1,
        beforePostpone: 'ADVANCE',
        advanceDay: 5,
      }),
    ).toThrow(/期数对不上/);
  });

  it('房东落库端期数不一致同样失败', () => {
    expect(() =>
      buildLandlordStagesQft({
        contractStart: '2000-01-01',
        contractEnd: '2030-01-01',
        rentPrice: '1000.00',
        paymentMethodCode: 'monthly',
        freeRentDays: 0,
        annualEscalationPct: 0,
        beforePostpone: 'ADVANCE',
        advanceDay: 5,
        fixedDay: null,
      }),
    ).toThrow(/期数对不上/);
  });

  it('证件类型：登记租客拒绝枚举外的 identityType', async () => {
    const room = await createRoom('cert-type-invalid');
    for (const identityType of ['SOCIAL_SECURITY_CARD', 'FOREIGN_PERMIT', 'NOT_A_CERT_TYPE']) {
      const res = await req('POST', '/api/v1/contracts/register-tenant', {
        token: adminToken,
        body: sampleABody(room, 0, { identityType }),
      });
      expect(res.status, `${identityType}: ${JSON.stringify(res.json)}`).toBe(400);
      expect(res.json.error?.code).toBe('VALIDATION_ERROR');
      expect(res.json.error?.message).toContain('证件类型');
    }
  });

  it('证件类型：登记租客拒绝同住人枚举外的 idType', async () => {
    const room = await createRoom('cert-type-cohabit');
    for (const idType of ['SOCIAL_SECURITY_CARD', 'FOREIGN_PERMIT', 'NOT_A_CERT_TYPE']) {
      const res = await req('POST', '/api/v1/contracts/register-tenant', {
        token: adminToken,
        body: sampleABody(room, 0, {
          cohabitants: [{ name: `${TEST_PREFIX} 同住人`, idType }],
        }),
      });
      expect(res.status, `${idType}: ${JSON.stringify(res.json)}`).toBe(400);
      expect(res.json.error?.code).toBe('VALIDATION_ERROR');
      expect(res.json.error?.message).toContain('证件类型');
    }
  });

  it('证件类型：合法枚举值 SOCIAL_SECURITY / FOREIGN_PERM_RES 可通过登记校验', async () => {
    const room = await createRoom('cert-type-valid');
    for (const identityType of ['SOCIAL_SECURITY', 'FOREIGN_PERM_RES']) {
      const res = await req('POST', '/api/v1/contracts/register-tenant/check', {
        token: adminToken,
        body: sampleABody(room, 0, { identityType }),
      });
      expect(res.status, `${identityType}: ${JSON.stringify(res.json)}`).toBe(200);
      expect(res.json.data?.canRegister).toBe(true);
    }

    const cohabit = await req('POST', '/api/v1/contracts/register-tenant/check', {
      token: adminToken,
      body: sampleABody(room, 0, {
        cohabitants: [{ name: `${TEST_PREFIX} 同住人`, idType: 'SOCIAL_SECURITY' }],
      }),
    });
    expect(cohabit.status, JSON.stringify(cohabit.json)).toBe(200);
    expect(cohabit.json.data?.canRegister).toBe(true);
  });
});
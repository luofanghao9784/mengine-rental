import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword, REDACTED_MONEY, toDecimal, toMoneyStr } from '@mengine/domain-rules';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { DomainHttpException } from '../src/common/http-envelope';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import {
  parseTenantPaymentMethod,
  previewQftTenantSchedule,
  redactTenantReceivablePreview,
} from '../src/modules/contract/tenant-registration.helper';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

/**
 * 验收口径：docs/qft-replica/acceptance/batch3-payment-method-fix.md
 * 金额是手算字面量。提前天数取 0，应收日等于账期起日，标「内部约定，待实测」。
 */

function requireE2ESeedPassword(): string {
  const value = process.env.E2E_SEED_PASSWORD;
  if (!value) {
    throw new Error('E2E_SEED_PASSWORD must be set for payment-method-full-irregular.spec.ts');
  }
  return value;
}

const SEED_PASSWORD = requireE2ESeedPassword();
const REPO_ROOT = path.resolve(__dirname, '../../..');
const YEAR_START = '2026-01-01';
const YEAR_END = '2026-12-31';
const HALF_END = '2026-06-30';
const MONTHLY_RENT = '3000.00';
const YEAR_DEPOSIT = '3000.00';
const YEAR_RENT = '36000.00';
const YEAR_RECEIVABLE = '39000.00';
const IRREGULAR_RENT = '1600.00';
const IRREGULAR_DEPOSIT = '1600.00';
const IRREGULAR_TOTAL = '11200.00';
const INVALID_PAYMENT_MESSAGE = '缴费方式无效：须为整数。全额支付为 0，不规则分期为 -1，按月间隔为 1 到 120';
const IRREGULAR_REQUIRED_MESSAGE = '不规则分期须提供 irregularPayList';

type StageExpect = {
  startDate: string;
  endDate: string;
  dueDate: string;
  grossRent: string;
  depositAmount: string;
  netPayableOrReceivable: string;
};

type MoneyTotals = { rent: string; deposit: string; receivable: string };

const YEAR_TOTALS: MoneyTotals = { rent: YEAR_RENT, deposit: YEAR_DEPOSIT, receivable: YEAR_RECEIVABLE };

function stagesOf(
  spans: Array<[string, string]>,
  gross: string,
): StageExpect[] {
  // 全房通口径：合同押金已单列押金单，分期不再带押金，本期应收=本期房租。
  return spans.map(([startDate, endDate]) => ({
    startDate,
    endDate,
    dueDate: startDate,
    grossRent: gross,
    depositAmount: '0.00',
    netPayableOrReceivable: gross,
  }));
}

const MONTHLY_SPANS: Array<[string, string]> = [
  ['2026-01-01', '2026-01-31'],
  ['2026-02-01', '2026-02-28'],
  ['2026-03-01', '2026-03-31'],
  ['2026-04-01', '2026-04-30'],
  ['2026-05-01', '2026-05-31'],
  ['2026-06-01', '2026-06-30'],
  ['2026-07-01', '2026-07-31'],
  ['2026-08-01', '2026-08-31'],
  ['2026-09-01', '2026-09-30'],
  ['2026-10-01', '2026-10-31'],
  ['2026-11-01', '2026-11-30'],
  ['2026-12-01', '2026-12-31'],
];

const TWO_MONTH_SPANS: Array<[string, string]> = [
  ['2026-01-01', '2026-02-28'],
  ['2026-03-01', '2026-04-30'],
  ['2026-05-01', '2026-06-30'],
  ['2026-07-01', '2026-08-31'],
  ['2026-09-01', '2026-10-31'],
  ['2026-11-01', '2026-12-31'],
];

const QUARTER_SPANS: Array<[string, string]> = [
  ['2026-01-01', '2026-03-31'],
  ['2026-04-01', '2026-06-30'],
  ['2026-07-01', '2026-09-30'],
  ['2026-10-01', '2026-12-31'],
];

const FOUR_MONTH_SPANS: Array<[string, string]> = [
  ['2026-01-01', '2026-04-30'],
  ['2026-05-01', '2026-08-31'],
  ['2026-09-01', '2026-12-31'],
];

const HALF_YEAR_SPANS: Array<[string, string]> = [
  ['2026-01-01', '2026-06-30'],
  ['2026-07-01', '2026-12-31'],
];

const FULL_SPAN: Array<[string, string]> = [['2026-01-01', '2026-12-31']];

const IRREGULAR_STAGES: StageExpect[] = [
  {
    startDate: '2026-01-01',
    endDate: '2026-02-28',
    dueDate: '2026-01-01',
    grossRent: '3200.00',
    depositAmount: '0.00',
    netPayableOrReceivable: '3200.00',
  },
  {
    startDate: '2026-03-01',
    endDate: '2026-04-30',
    dueDate: '2026-03-01',
    grossRent: '3000.00',
    depositAmount: '0.00',
    netPayableOrReceivable: '3000.00',
  },
  {
    startDate: '2026-05-01',
    endDate: '2026-06-30',
    dueDate: '2026-05-01',
    grossRent: '3400.00',
    depositAmount: '0.00',
    netPayableOrReceivable: '3400.00',
  },
];

function irregularPayList() {
  return IRREGULAR_STAGES.map((stage, index) => ({
    payCount: index + 1,
    startDate: stage.startDate,
    endDate: stage.endDate,
    dueDate: stage.dueDate,
    freeRentDays: 0,
    stageAmount: stage.grossRent,
  }));
}

function expectRejectedPayment(value: unknown): void {
  try {
    parseTenantPaymentMethod(value);
    throw new Error(`缴费方式 ${String(value)} 应当被拒绝`);
  } catch (err) {
    expect(err, `缴费方式 ${String(value)} 应被拒绝`).toBeInstanceOf(DomainHttpException);
    const error = err as DomainHttpException;
    expect(error.getStatus(), `缴费方式 ${String(value)} 的状态码`).toBe(400);
    expect(error.message, `缴费方式 ${String(value)} 的错误说明`).toBe(INVALID_PAYMENT_MESSAGE);
  }
}

describe('缴费方式解析：全额支付与不规则分期', () => {
  it('保留 0 与 -1，旧英文码仍得到 1', () => {
    expect(parseTenantPaymentMethod(0)).toBe(0);
    expect(parseTenantPaymentMethod('0')).toBe(0);
    expect(parseTenantPaymentMethod(' 0 ')).toBe(0);
    expect(parseTenantPaymentMethod(-1)).toBe(-1);
    expect(parseTenantPaymentMethod('-1')).toBe(-1);
    expect(parseTenantPaymentMethod(1)).toBe(1);
    expect(parseTenantPaymentMethod('12')).toBe(12);
    expect(parseTenantPaymentMethod(49)).toBe(49);
    expect(parseTenantPaymentMethod(50)).toBe(50);
    expect(parseTenantPaymentMethod(120)).toBe(120);
    expect(parseTenantPaymentMethod('monthly')).toBe(1);
    expect(parseTenantPaymentMethod('quarterly')).toBe(1);
    expect(parseTenantPaymentMethod('half_yearly')).toBe(1);
    expect(parseTenantPaymentMethod('semi_annual')).toBe(1);
    expect(parseTenantPaymentMethod('yearly')).toBe(1);
    expect(parseTenantPaymentMethod('annual')).toBe(1);
    expect(parseTenantPaymentMethod('one_time')).toBe(1);
  });

  it('非整数、小数、前导零和超大数返回 400', () => {
    for (const value of ['abc', '1.5', '-2', '999', '00', '01', '1e2', '1abc', '+1', '', 1.5, -2, 999, 121]) {
      expectRejectedPayment(value);
    }
  });

  it('不规则分期没有分期表时拒绝，不落到月付', () => {
    try {
      previewQftTenantSchedule(
        {
          leaseStarttime: YEAR_START,
          leaseEndtime: YEAR_END,
          leasePrice: MONTHLY_RENT,
          depositMoney: YEAR_DEPOSIT,
          paymentMethod: -1,
          beforePostpone: 'ADVANCE',
          advanceDay: 0,
        },
        '0.00',
        null,
      );
      throw new Error('缺少分期表时应当拒绝');
    } catch (err) {
      expect(err).toBeInstanceOf(DomainHttpException);
      const error = err as DomainHttpException;
      expect(error.getStatus()).toBe(400);
      expect(error.message).toBe(IRREGULAR_REQUIRED_MESSAGE);
    }
  });

  it('租金可见、押金不可见时，应收汇总整笔遮蔽', () => {
    const preview = {
      totalRentAmount: YEAR_RENT,
      depositAmount: YEAR_DEPOSIT,
      totalReceivable: YEAR_RECEIVABLE,
      totalAmount: YEAR_RECEIVABLE,
      stages: [
        {
          grossRent: YEAR_RENT,
          grossRentAmount: YEAR_RENT,
          netRentAmount: YEAR_RENT,
          depositAmount: YEAR_DEPOSIT,
          netPayableOrReceivable: YEAR_RECEIVABLE,
          stageTotalAmount: YEAR_RECEIVABLE,
        },
      ],
    };
    const masked = redactTenantReceivablePreview(preview, {
      rentVisible: true,
      depositVisible: false,
      receivableVisible: false,
    });
    expect(masked).not.toBe(preview);
    expect(preview.totalReceivable).toBe(YEAR_RECEIVABLE);
    expect(masked.totalRentAmount).toBe(YEAR_RENT);
    expect(masked.stages[0]?.grossRent).toBe(YEAR_RENT);
    expect(masked.depositAmount).toBe(REDACTED_MONEY);
    expect(masked.totalReceivable).toBe(REDACTED_MONEY);
    expect(masked.totalAmount).toBe(REDACTED_MONEY);
    expect(masked.stages[0]?.depositAmount).toBe(REDACTED_MONEY);
    expect(masked.stages[0]?.netPayableOrReceivable).toBe(REDACTED_MONEY);
    expect(masked.stages[0]?.stageTotalAmount).toBe(REDACTED_MONEY);
    const text = JSON.stringify(masked);
    expect(text.includes(YEAR_RECEIVABLE), '部分和 39000.00 不得出现').toBe(false);
    expect(text.includes(YEAR_DEPOSIT), '押金 3000.00 不得出现').toBe(false);
    const visible = redactTenantReceivablePreview(preview, {
      rentVisible: true,
      depositVisible: true,
      receivableVisible: true,
    });
    expect(visible).toBe(preview);
  });

  it('下拉全额支付的值是 0，登记弹窗提交不再把非不规则夹成至少 1', () => {
    const labels = readFileSync(
      path.join(REPO_ROOT, 'apps/web/src/components/property/property-labels.ts'),
      'utf8',
    );
    const modal = readFileSync(
      path.join(REPO_ROOT, 'apps/web/src/components/property/register-tenant-modal.tsx'),
      'utf8',
    );
    expect(labels.includes("{ value: 0, label: '全额支付' }")).toBe(true);
    expect(modal.includes('paymentMethod: isIrregular ? -1 : Math.max(1, paymentMethod)')).toBe(false);
  });

  it('续约与微信登记不调用本次缴费方式解析', () => {
    const service = readFileSync(
      path.join(REPO_ROOT, 'apps/api/src/modules/contract/contract.service.ts'),
      'utf8',
    );
    const renewStart = service.indexOf('async renewContract(');
    const renewEnd = service.indexOf('async extendContract(', renewStart);
    expect(renewStart === -1).toBe(false);
    expect(renewEnd > renewStart).toBe(true);
    const renewBody = service.slice(renewStart, renewEnd);
    expect(renewBody.includes('previewTenantReceivableBillsQft')).toBe(true);
    expect(renewBody.includes('parseTenantPaymentMethod')).toBe(false);
    expect(renewBody.includes('previewQftTenantSchedule')).toBe(false);
    const wechat = readFileSync(
      path.join(REPO_ROOT, 'apps/api/src/modules/operations/qft-admin-wechat.service.ts'),
      'utf8',
    );
    expect(wechat.includes('parseTenantPaymentMethod')).toBe(false);
    expect(wechat.includes('normalizeTenantCreateInput')).toBe(false);
    expect(wechat.includes('previewQftTenantSchedule')).toBe(false);
  });
});

type JsonRecord = Record<string, unknown>;

type ApiResult = {
  status: number;
  json: {
    data?: JsonRecord & {
      id?: string;
      rooms?: Array<{ id: string }>;
      tokens?: { accessToken?: string };
      stages?: Array<JsonRecord>;
      rentStages?: Array<JsonRecord>;
    };
    error?: { message?: string };
  };
};

function collectMoneyStrings(value: unknown, found: string[] = []): string[] {
  if (typeof value === 'string') {
    if (/^\d+\.\d{2}$/.test(value)) found.push(value);
    return found;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectMoneyStrings(item, found);
    return found;
  }
  if (value && typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) collectMoneyStrings(item, found);
  }
  return found;
}

describe('全额支付与不规则分期的试算、登记和权限', () => {
  let app: NestFastifyApplication;
  let tenantPrisma: TenantPrismaService;
  let adminToken = '';
  let betaToken = '';
  let readOnlyToken = '';
  let salesmanToken = '';
  let salesmanMemberId = '';
  let noModuleToken = '';
  let otherStoreToken = '';
  let communityId = '';
  let previewHousingId = '';
  let previewRoomId = '';
  const createdHousingIds: string[] = [];
  const createdPositionIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdMemberIds: string[] = [];
  let seq = 800;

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
    expect(pos.status, JSON.stringify(pos.json)).toBe(201);
    const positionId = pos.json.data?.id as string;
    createdPositionIds.push(positionId);
    const userId = randomUUID();
    const memberId = randomUUID();
    createdUserIds.push(userId);
    createdMemberIds.push(memberId);
    await tenantPrisma.runtime.userAccount.create({
      data: {
        id: userId,
        username: `${input.roleCode.toLowerCase()}@demo.local`,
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
      body: {
        account: `${input.roleCode.toLowerCase()}@demo.local`,
        password: SEED_PASSWORD,
        companyId: DEMO_IDS.companyAlpha,
      },
    });
    expect(login.status, JSON.stringify(login.json)).toBe(200);
    return { token: login.json.data?.tokens?.accessToken as string, memberId };
  }

  async function createRoom(label: string): Promise<{ housingId: string; roomId: string }> {
    seq += 1;
    const created = await req('POST', '/api/v1/housings', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId,
        businessType: 'WHOLE',
        doorNumber: `测试-勿用-${seq}`,
        houseCode: `测试-勿用-${label}-${seq}`,
        roomCount: 1,
        defaultPricingAmount: MONTHLY_RENT,
      },
    });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const housingId = created.json.data?.id as string;
    const roomId = created.json.data?.rooms?.[0]?.id as string;
    expect(housingId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(roomId).toMatch(/^[0-9a-f-]{36}$/i);
    createdHousingIds.push(housingId);
    return { housingId, roomId };
  }

  function yearPreviewBody(room: { housingId: string; roomId: string }, extra: JsonRecord): JsonRecord {
    return {
      rentType: 'TENANT_RECEIVABLE',
      businessType: 'WHOLE',
      housingId: room.housingId,
      roomId: room.roomId,
      leaseStarttime: YEAR_START,
      leaseEndtime: YEAR_END,
      limitYear: 1,
      limitMonth: 0,
      limitDay: 0,
      leasePrice: MONTHLY_RENT,
      depositMoney: YEAR_DEPOSIT,
      beforePostpone: 'ADVANCE',
      advanceDay: 0,
      giveDays: 0,
      addType: 0,
      priceUnit: 'PER_MONTH',
      applyEarnestDeduction: false,
      alignLandlord: false,
      ...extra,
    };
  }

  async function preview(token: string, body: JsonRecord): Promise<ApiResult> {
    return req('POST', '/api/v1/contracts/preview-bills', { token, body });
  }

  function expectSnapshot(data: JsonRecord | undefined, stages: StageExpect[], totals: MoneyTotals): void {
    expect(data?.totalStages).toBe(stages.length);
    expect(data?.billsToGenerateCount).toBe(stages.length);
    expect(data?.totalRentAmount).toBe(totals.rent);
    expect(data?.depositAmount).toBe(totals.deposit);
    expect(data?.totalReceivable).toBe(totals.receivable);
    expect(data?.totalAmount).toBe(totals.receivable);
    expect(data?.otherDepositsTotal).toBe('0.00');
    expect(data?.otherFeesTotal).toBe('0.00');
    const depositBill = data?.depositBill as { name?: string; amount?: string } | null | undefined;
    if (totals.deposit === '0.00') {
      expect(depositBill ?? null).toBeNull();
    } else {
      expect(depositBill?.name).toBe('缴纳押金');
      expect(depositBill?.amount).toBe(totals.deposit);
    }
    expect(data?.earnestDeduction).toBe('0.00');
    expect(data?.couponDeduction).toBe('0.00');
    const rows = data?.stages as JsonRecord[] | undefined;
    const income = data?.incomeList as JsonRecord[] | undefined;
    expect(rows).toHaveLength(stages.length);
    expect(income).toHaveLength(stages.length);
    stages.forEach((expected, index) => {
      const row = rows?.[index];
      const raw = income?.[index];
      expect(row?.payCount, `第 ${index + 1} 期期次`).toBe(index + 1);
      expect(row?.yearIndex, `第 ${index + 1} 期年度`).toBe(1);
      expect(row?.startDate, `第 ${index + 1} 期开始`).toBe(expected.startDate);
      expect(row?.endDate, `第 ${index + 1} 期结束`).toBe(expected.endDate);
      expect(row?.dueDate, `第 ${index + 1} 期应收日`).toBe(expected.dueDate);
      expect(row?.grossRent, `第 ${index + 1} 期房租`).toBe(expected.grossRent);
      expect(row?.grossRentAmount, `第 ${index + 1} 期房租金额`).toBe(expected.grossRent);
      expect(row?.netRentAmount, `第 ${index + 1} 期净房租`).toBe(expected.grossRent);
      expect(row?.depositAmount, `第 ${index + 1} 期押金`).toBe(expected.depositAmount);
      expect(row?.netPayableOrReceivable, `第 ${index + 1} 期应收`).toBe(expected.netPayableOrReceivable);
      expect(row?.stageTotalAmount, `第 ${index + 1} 期合计`).toBe(expected.netPayableOrReceivable);
      expect(row?.freeRentDays).toBe(0);
      expect(row?.freeRentDeduction).toBe('0.00');
      expect(row?.repairDeduction).toBe('0.00');
      expect(row?.otherFeeAdd).toBe('0.00');
      expect(row?.otherFeeDeduct).toBe('0.00');
      expect(row?.otherFeesAmount).toBe('0.00');
      expect(row?.earnestDeduction).toBe('0.00');
      expect(row?.earnestDeducted).toBe('0.00');
      expect(row?.couponDeduction).toBe('0.00');
      expect(row?.couponDeducted).toBe('0.00');
      expect(row?.willGenerateBill).toBe(true);
      expect(raw?.grossRent).toBe(expected.grossRent);
      expect(raw?.depositAmount).toBe(expected.depositAmount);
      expect(raw?.netPayableOrReceivable).toBe(expected.netPayableOrReceivable);
      expect(raw?.dueDate).toBe(expected.dueDate);
    });
  }

  async function registerTenant(
    room: { housingId: string; roomId: string },
    extra: JsonRecord,
    leaseEnd = YEAR_END,
  ): Promise<ApiResult> {
    return req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: {
        ...yearPreviewBody(room, extra),
        leaseEndtime: leaseEnd,
        name: '测试-勿用 张三',
        phone: nextPhone(),
        tenantNature: 'PERSONAL',
        identityType: 'PASSPORT',
        internalRemark: '测试-勿用 全额支付验收',
      },
    });
  }

  async function loadBills(contractId: string) {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.financeBill.findMany({
        where: { contractId, deletedAt: null },
        orderBy: [{ billPeriodStart: 'asc' }, { createdAt: 'asc' }],
        include: { flowAllocations: true },
      }),
    );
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
    expect(adminLogin.status, JSON.stringify(adminLogin.json)).toBe(200);
    adminToken = adminLogin.json.data?.tokens?.accessToken as string;

    const betaLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyBeta },
    });
    expect(betaLogin.status, JSON.stringify(betaLogin.json)).toBe(200);
    betaToken = betaLogin.json.data?.tokens?.accessToken as string;

    const community = await req('POST', '/api/v1/properties/communities', {
      token: adminToken,
      body: {
        cityId: DEMO_IDS.cityShanghai,
        communityName: `测试-勿用 小区A-${Date.now().toString().slice(-6)}`,
        address: '测试-勿用 示例路 1 号',
      },
    });
    expect(community.status, JSON.stringify(community.json)).toBe(201);
    communityId = community.json.data?.id as string;

    const previewRoom = await createRoom('preview');
    previewHousingId = previewRoom.housingId;
    previewRoomId = previewRoom.roomId;

    const stamp = Date.now().toString().slice(-6);
    const reader = await createStaff({
      roleCode: `PM22-R6-${stamp}`,
      roleName: `测试-勿用 只读无金额${stamp}`,
      dataRange: 'STORE',
      authCodes: ['contract:treaty:view', 'contract:treaty:create'],
      moneyVisible: false,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 只读无金额',
    });
    readOnlyToken = reader.token;

    const salesman = await createStaff({
      roleCode: `PM22-R4-${stamp}`,
      roleName: `测试-勿用 业务员${stamp}`,
      dataRange: 'SELF',
      authCodes: ['contract:treaty:view', 'contract:treaty:create'],
      moneyVisible: false,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 业务员',
    });
    salesmanToken = salesman.token;
    salesmanMemberId = salesman.memberId;

    const noModule = await createStaff({
      roleCode: `PM22-R7-${stamp}`,
      roleName: `测试-勿用 无模块${stamp}`,
      dataRange: 'STORE',
      authCodes: [],
      moneyVisible: false,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 无模块',
    });
    noModuleToken = noModule.token;

    const otherStore = await createStaff({
      roleCode: `PM22-R8-${stamp}`,
      roleName: `测试-勿用 他店${stamp}`,
      dataRange: 'STORE',
      authCodes: ['contract:treaty:view', 'contract:treaty:create'],
      moneyVisible: true,
      storeId: DEMO_IDS.storeXuhui,
      departmentId: DEMO_IDS.deptAlphaXuhui,
      displayName: '测试-勿用 他店',
    });
    otherStoreToken = otherStore.token;
  });

  afterAll(async () => {
    if (tenantPrisma) {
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
    }
    await app?.close();
  });

  it('R1 全额支付试算只有 1 张，房租 36000、押金 3000、应收 39000', async () => {
    const room = { housingId: previewHousingId, roomId: previewRoomId };
    const byNumber = await preview(adminToken, yearPreviewBody(room, { paymentMethod: 0 }));
    expect(byNumber.status, JSON.stringify(byNumber.json)).toBe(200);
    expectSnapshot(
      byNumber.json.data,
      stagesOf(FULL_SPAN, YEAR_RENT),
      YEAR_TOTALS,
    );
    const byString = await preview(adminToken, yearPreviewBody(room, { paymentMethod: '0' }));
    expect(byString.status, JSON.stringify(byString.json)).toBe(200);
    expect(byString.json.data?.totalStages).toBe(1);
    expect(byString.json.data?.totalReceivable).toBe(YEAR_RECEIVABLE);
  });

  it('半年付仍是 2 期，首期 21000、次期 18000，合计 39000', async () => {
    const res = await preview(
      adminToken,
      yearPreviewBody({ housingId: previewHousingId, roomId: previewRoomId }, { paymentMethod: 6 }),
    );
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expectSnapshot(
      res.json.data,
      stagesOf(HALF_YEAR_SPANS, '18000.00'),
      YEAR_TOTALS,
    );
  });

  it('月付、二月付、季付、四月付、年付逐字段与改前相同', async () => {
    const cases: Array<{ method: number; stages: StageExpect[] }> = [
      { method: 1, stages: stagesOf(MONTHLY_SPANS, '3000.00') },
      { method: 2, stages: stagesOf(TWO_MONTH_SPANS, '6000.00') },
      { method: 3, stages: stagesOf(QUARTER_SPANS, '9000.00') },
      { method: 4, stages: stagesOf(FOUR_MONTH_SPANS, '12000.00') },
      { method: 12, stages: stagesOf(FULL_SPAN, YEAR_RENT) },
    ];
    for (const item of cases) {
      const res = await preview(
        adminToken,
        yearPreviewBody({ housingId: previewHousingId, roomId: previewRoomId }, { paymentMethod: item.method }),
      );
      expect(res.status, `缴费方式 ${item.method} ${JSON.stringify(res.json)}`).toBe(200);
      expectSnapshot(res.json.data, item.stages, YEAR_TOTALS);
    }
  });

  it('旧英文码 monthly 与 one_time 在试算里仍按月付拆成 12 期', async () => {
    const monthly = await preview(
      adminToken,
      yearPreviewBody({ housingId: previewHousingId, roomId: previewRoomId }, { paymentMethodCode: 'monthly' }),
    );
    expect(monthly.status, JSON.stringify(monthly.json)).toBe(200);
    expectSnapshot(
      monthly.json.data,
      stagesOf(MONTHLY_SPANS, '3000.00'),
      YEAR_TOTALS,
    );
    const oneTime = await preview(
      adminToken,
      yearPreviewBody({ housingId: previewHousingId, roomId: previewRoomId }, { paymentMethodCode: 'one_time' }),
    );
    expect(oneTime.status, JSON.stringify(oneTime.json)).toBe(200);
    expect(oneTime.json.data?.totalStages).toBe(12);
    expect(oneTime.json.data?.totalReceivable).toBe(YEAR_RECEIVABLE);
  });

  it('试算优先 paymentMethod，登记优先 paymentMethodCode', async () => {
    const previewFirst = await preview(
      adminToken,
      yearPreviewBody(
        { housingId: previewHousingId, roomId: previewRoomId },
        { paymentMethod: 0, paymentMethodCode: '6' },
      ),
    );
    expect(previewFirst.status, JSON.stringify(previewFirst.json)).toBe(200);
    expect(previewFirst.json.data?.totalStages).toBe(1);
    expect(previewFirst.json.data?.totalReceivable).toBe(YEAR_RECEIVABLE);

    const room = await createRoom('precedence');
    const registered = await registerTenant(room, { paymentMethod: 0, paymentMethodCode: '6' });
    expect(registered.status, JSON.stringify(registered.json)).toBe(201);
    const contractId = registered.json.data?.id as string;
    const detail = await req('GET', `/api/v1/contracts/${contractId}`, { token: adminToken });
    expect(detail.status).toBe(200);
    expect(detail.json.data?.rentStages).toHaveLength(2);
  });

  it('RC-08 不规则分期是 3 张，应收 4800、3000、3400，合计 11200', async () => {
    const body = yearPreviewBody(
      { housingId: previewHousingId, roomId: previewRoomId },
      {
        leaseEndtime: HALF_END,
        limitYear: 0,
        limitMonth: 6,
        limitDay: 0,
        leasePrice: IRREGULAR_RENT,
        depositMoney: IRREGULAR_DEPOSIT,
        paymentMethod: -1,
        irregularPayList: irregularPayList(),
      },
    );
    const res = await preview(adminToken, body);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expectSnapshot(res.json.data, IRREGULAR_STAGES, {
      rent: '9600.00',
      deposit: IRREGULAR_DEPOSIT,
      receivable: IRREGULAR_TOTAL,
    });

    const room = await createRoom('irregular');
    const registered = await registerTenant(
      room,
      {
        leaseEndtime: HALF_END,
        limitYear: 0,
        limitMonth: 6,
        limitDay: 0,
        leasePrice: IRREGULAR_RENT,
        depositMoney: IRREGULAR_DEPOSIT,
        paymentMethod: -1,
        irregularPayList: irregularPayList(),
      },
      HALF_END,
    );
    expect(registered.status, JSON.stringify(registered.json)).toBe(201);
    const bills = await loadBills(registered.json.data?.id as string);
    expect(bills).toHaveLength(4);
    const depositBill = bills.find((bill) => bill.billTerm === '押金');
    expect(depositBill?.billTerm).toBe('押金');
    expect(toMoneyStr(depositBill!.receivableAmount)).toBe(IRREGULAR_DEPOSIT);
    const rentBills = bills
      .filter((bill) => bill.billTerm !== '押金')
      .sort((left, right) => left.billPeriodStart!.getTime() - right.billPeriodStart!.getTime());
    expect(
      rentBills.map((bill) => [
        bill.billTerm,
        bill.billPeriodStart!.toISOString().slice(0, 10),
        toMoneyStr(bill.receivableAmount),
      ]),
    ).toEqual([
      ['1/3期', '2026-01-01', '3200.00'],
      ['2/3期', '2026-03-01', '3000.00'],
      ['3/3期', '2026-05-01', '3400.00'],
    ]);
    expect(rentBills.map((bill) => toMoneyStr(bill.receivableAmount))).toEqual(['3200.00', '3000.00', '3400.00']);
    let sum = toDecimal(0);
    for (const bill of bills) sum = sum.plus(toMoneyStr(bill.receivableAmount));
    expect(toMoneyStr(sum)).toBe(IRREGULAR_TOTAL);
  });

  it('登记全额支付出押金单 + 1 张房租账单，房租收 36000 后已收款，再收 0.01 被拒', async () => {
    const room = await createRoom('lump');
    const registered = await registerTenant(room, { paymentMethod: 0 });
    expect(registered.status, JSON.stringify(registered.json)).toBe(201);
    const contractId = registered.json.data?.id as string;
    const detail = await req('GET', `/api/v1/contracts/${contractId}`, { token: adminToken });
    expect(detail.status).toBe(200);
    expect(detail.json.data?.rentStages).toHaveLength(1);
    expect(detail.json.data?.rentStages?.[0]?.stageAmount).toBe(YEAR_RENT);

    const bills = await loadBills(contractId);
    expect(bills).toHaveLength(2);
    const depositBill = bills.find((row) => row.billTerm === '押金');
    const bill = bills.find((row) => row.billTerm !== '押金');
    if (!bill || !depositBill) throw new Error('登记后应有押金单和 1 张房租账单');
    expect(toMoneyStr(depositBill.receivableAmount)).toBe(YEAR_DEPOSIT);
    expect(toMoneyStr(bill.receivableAmount)).toBe(YEAR_RENT);
    expect(toMoneyStr(bill.debtAmount)).toBe(YEAR_RENT);
    expect(bill.billStatus).toBe('PENDING');

    const settled = await req('POST', `/api/v1/finance/bills/${bill.id}/settle`, {
      token: adminToken,
      headers: { 'idempotency-key': `pm22-settle-${randomUUID()}` },
      body: {
        paymentMethodCode: 'CASH',
        tradeAmount: YEAR_RENT,
        transactionAt: '2026-01-02T08:00:00.000Z',
        evidencePictureUrls: [],
        version: bill.version,
      },
    });
    expect(settled.status, JSON.stringify(settled.json)).toBe(200);

    const paid = await loadBills(contractId);
    expect(paid).toHaveLength(2);
    const paidRent = paid.find((row) => row.billTerm !== '押金')!;
    expect(paidRent.billStatus).toBe('SETTLED');
    expect(toMoneyStr(paidRent.realAmount)).toBe(YEAR_RENT);
    expect(toMoneyStr(paidRent.debtAmount)).toBe('0.00');
    const flowIds = [...new Set(paidRent.flowAllocations.map((row) => row.flowId))];
    expect(flowIds).toHaveLength(1);
    let allocated = toDecimal(0);
    for (const row of paidRent.flowAllocations) allocated = allocated.plus(toMoneyStr(row.allocatedAmount));
    expect(toMoneyStr(allocated)).toBe(YEAR_RENT);

    const overpay = await req('POST', `/api/v1/finance/bills/${bill.id}/settle`, {
      token: adminToken,
      headers: { 'idempotency-key': `pm22-overpay-${randomUUID()}` },
      body: {
        paymentMethodCode: 'CASH',
        tradeAmount: '0.01',
        transactionAt: '2026-01-03T08:00:00.000Z',
        evidencePictureUrls: [],
        version: bill.version,
      },
    });
    expect(overpay.status, JSON.stringify(overpay.json)).toBe(409);
    const stillPaid = await loadBills(contractId);
    const stillPaidRent = stillPaid.find((row) => row.billTerm !== '押金')!;
    expect(stillPaidRent.billStatus).toBe('SETTLED');
    expect(toMoneyStr(stillPaidRent.realAmount)).toBe(YEAR_RENT);
    expect(toMoneyStr(stillPaidRent.debtAmount)).toBe('0.00');
    const flowsAfter = [...new Set(stillPaidRent.flowAllocations.map((row) => row.flowId))];
    expect(flowsAfter).toHaveLength(1);
  });

  it('非法缴费方式在试算和登记都返回 400，不再静默变成月付', async () => {
    const room = { housingId: previewHousingId, roomId: previewRoomId };
    for (const value of ['abc', '1.5', '-2', '999', 1.5, -2, 999]) {
      const previewRes = await preview(adminToken, yearPreviewBody(room, { paymentMethod: value }));
      expect(previewRes.status, `试算 ${String(value)} ${JSON.stringify(previewRes.json)}`).toBe(400);
      expect(previewRes.json.error?.message ?? '').toBe(INVALID_PAYMENT_MESSAGE);
    }
    const missingList = await preview(adminToken, yearPreviewBody(room, { paymentMethod: -1 }));
    expect(missingList.status, JSON.stringify(missingList.json)).toBe(400);
    expect(missingList.json.error?.message ?? '').toBe(IRREGULAR_REQUIRED_MESSAGE);

    const registerRoom = await createRoom('invalid');
    for (const value of ['abc', '1.5', '-2', '999']) {
      const registered = await registerTenant(registerRoom, { paymentMethod: value });
      expect(registered.status, `登记 ${String(value)} ${JSON.stringify(registered.json)}`).toBe(400);
      expect(registered.json.error?.message ?? '').toBe(INVALID_PAYMENT_MESSAGE);
    }
    const irregularMissing = await registerTenant(registerRoom, { paymentMethod: -1 });
    expect(irregularMissing.status).toBe(400);
    expect(irregularMissing.json.error?.message ?? '').toBe(IRREGULAR_REQUIRED_MESSAGE);
    const contracts = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.contractTreaty.count({ where: { roomId: registerRoom.roomId, deletedAt: null } }),
    );
    expect(contracts).toBe(0);
  });

  it('请求体租金或押金为掩码时返回 400', async () => {
    const room = { housingId: previewHousingId, roomId: previewRoomId };
    const maskedRent = await preview(adminToken, yearPreviewBody(room, { paymentMethod: 0, leasePrice: REDACTED_MONEY }));
    expect(maskedRent.status, JSON.stringify(maskedRent.json)).toBe(400);
    expect(maskedRent.json.error?.message ?? '').toBe('leasePrice 不能写回掩码值');
    const maskedDeposit = await preview(
      adminToken,
      yearPreviewBody(room, { paymentMethod: 0, depositMoney: REDACTED_MONEY }),
    );
    expect(maskedDeposit.status, JSON.stringify(maskedDeposit.json)).toBe(400);
    expect(maskedDeposit.json.error?.message ?? '').toBe('depositMoney 不能写回掩码值');

    const registerRoom = await createRoom('mask');
    const registerRent = await registerTenant(registerRoom, { paymentMethod: 0, leasePrice: REDACTED_MONEY });
    expect(registerRent.status, JSON.stringify(registerRent.json)).toBe(400);
    expect(registerRent.json.error?.message ?? '').toBe('rentPrice 不能写回掩码值');
    const registerDeposit = await registerTenant(registerRoom, { paymentMethod: 0, depositMoney: REDACTED_MONEY });
    expect(registerDeposit.status, JSON.stringify(registerDeposit.json)).toBe(400);
    expect(registerDeposit.json.error?.message ?? '').toBe('depositMoney 不能写回掩码值');
  });

  it('R6 无租金押金权限时，试算里的租金、押金和应收都是遮蔽值', async () => {
    const res = await preview(
      readOnlyToken,
      yearPreviewBody({ housingId: previewHousingId, roomId: previewRoomId }, { paymentMethod: 0 }),
    );
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json.data?.totalStages).toBe(1);
    expect(res.json.data?.totalRentAmount).toBe(REDACTED_MONEY);
    expect(res.json.data?.depositAmount).toBe(REDACTED_MONEY);
    expect(res.json.data?.totalReceivable).toBe(REDACTED_MONEY);
    expect(res.json.data?.totalAmount).toBe(REDACTED_MONEY);
    const stage = res.json.data?.stages?.[0];
    expect(stage?.grossRent).toBe(REDACTED_MONEY);
    expect(stage?.depositAmount).toBe(REDACTED_MONEY);
    expect(stage?.netPayableOrReceivable).toBe(REDACTED_MONEY);
    expect(stage?.stageTotalAmount).toBe(REDACTED_MONEY);
    const money = collectMoneyStrings(res.json);
    expect(money, `R6 响应含金额 ${money.join(',')}`).toEqual([]);
  });

  it('R4 只能看本人房间，且金额仍然遮蔽', async () => {
    const foreign = await preview(
      salesmanToken,
      yearPreviewBody({ housingId: previewHousingId, roomId: previewRoomId }, { paymentMethod: 0 }),
    );
    expect(foreign.status, JSON.stringify(foreign.json)).toBe(404);

    const own = await createRoom('salesman');
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.housing.update({ where: { id: own.housingId }, data: { salesmanMemberId } });
      await tx.room.update({ where: { id: own.roomId }, data: { salesmanMemberId } });
    });
    const visible = await preview(salesmanToken, yearPreviewBody(own, { paymentMethod: 0 }));
    expect(visible.status, JSON.stringify(visible.json)).toBe(200);
    expect(visible.json.data?.totalReceivable).toBe(REDACTED_MONEY);
    expect(visible.json.data?.totalRentAmount).toBe(REDACTED_MONEY);
    expect(visible.json.data?.depositAmount).toBe(REDACTED_MONEY);
    expect(collectMoneyStrings(visible.json)).toEqual([]);
  });

  it('R7 没有登记权限时试算返回 403', async () => {
    const res = await preview(
      noModuleToken,
      yearPreviewBody({ housingId: previewHousingId, roomId: previewRoomId }, { paymentMethod: 0 }),
    );
    expect(res.status, JSON.stringify(res.json)).toBe(403);
  });

  it('R8 同公司他店看不到本店房间', async () => {
    const res = await preview(
      otherStoreToken,
      yearPreviewBody({ housingId: previewHousingId, roomId: previewRoomId }, { paymentMethod: 0 }),
    );
    expect(res.status, JSON.stringify(res.json)).toBe(404);
    const registered = await req('POST', '/api/v1/contracts/register-tenant', {
      token: otherStoreToken,
      body: {
        ...yearPreviewBody({ housingId: previewHousingId, roomId: previewRoomId }, { paymentMethod: 0 }),
        name: '测试-勿用 张三',
        phone: nextPhone(),
        tenantNature: 'PERSONAL',
      },
    });
    expect(registered.status, JSON.stringify(registered.json)).toBe(404);
  });

  it('R9 他公司读不到、也写不了本合同与房间', async () => {
    const room = await createRoom('beta');
    const registered = await registerTenant(room, { paymentMethod: 0 });
    expect(registered.status, JSON.stringify(registered.json)).toBe(201);
    const contractId = registered.json.data?.id as string;

    const previewRes = await preview(betaToken, yearPreviewBody(room, { paymentMethod: 0 }));
    expect(previewRes.status, JSON.stringify(previewRes.json)).toBe(404);
    const detail = await req('GET', `/api/v1/contracts/${contractId}`, { token: betaToken });
    expect(detail.status, JSON.stringify(detail.json)).toBe(404);
    const write = await req('POST', '/api/v1/contracts/register-tenant', {
      token: betaToken,
      body: {
        ...yearPreviewBody(room, { paymentMethod: 0 }),
        name: '测试-勿用 张三',
        phone: nextPhone(),
        tenantNature: 'PERSONAL',
      },
    });
    expect(write.status, JSON.stringify(write.json)).toBe(404);
  });

  it('已经落成月付账单的合同，只改缴费方式码不会被重新出账', async () => {
    const historical = await createRoom('history');
    const registered = await registerTenant(historical, { paymentMethod: 1 });
    expect(registered.status, JSON.stringify(registered.json)).toBe(201);
    const contractId = registered.json.data?.id as string;
    const before = await req('GET', `/api/v1/contracts/${contractId}`, { token: adminToken });
    expect(before.json.data?.rentStages).toHaveLength(12);
    expect(before.json.data?.rentStages?.[0]?.stageAmount).toBe(MONTHLY_RENT);

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.contractTreaty.update({ where: { id: contractId }, data: { paymentMethodCode: '0' } });
    });

    const previewRes = await preview(adminToken, yearPreviewBody(historical, { paymentMethod: 0 }));
    expect(previewRes.status).toBe(200);
    expect(previewRes.json.data?.totalStages).toBe(1);
    expect(previewRes.json.data?.totalReceivable).toBe(YEAR_RECEIVABLE);

    const fresh = await createRoom('fresh');
    const freshContract = await registerTenant(fresh, { paymentMethod: 0 });
    expect(freshContract.status, JSON.stringify(freshContract.json)).toBe(201);
    const freshBills = await loadBills(freshContract.json.data?.id as string);
    expect(freshBills).toHaveLength(2);
    const freshRent = freshBills.find((row) => row.billTerm !== '押金')!;
    const freshDeposit = freshBills.find((row) => row.billTerm === '押金')!;
    expect(toMoneyStr(freshRent.receivableAmount)).toBe(YEAR_RENT);
    expect(toMoneyStr(freshDeposit.receivableAmount)).toBe(YEAR_DEPOSIT);

    const after = await req('GET', `/api/v1/contracts/${contractId}`, { token: adminToken });
    expect(after.status).toBe(200);
    expect(after.json.data?.rentStages).toHaveLength(12);
    expect(after.json.data?.rentStages?.[0]?.stageAmount).toBe(MONTHLY_RENT);
    const historicalBills = await loadBills(contractId);
    expect(historicalBills).toHaveLength(13);
    const historicalDeposit = historicalBills.find((row) => row.billTerm === '押金')!;
    expect(toMoneyStr(historicalDeposit.receivableAmount)).toBe(YEAR_DEPOSIT);
    const firstHistoricalRent = historicalBills.find((row) => row.billTerm === '1/12期')!;
    expect(toMoneyStr(firstHistoricalRent.receivableAmount)).toBe('3000.00');
    const stored = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.contractTreaty.findFirst({ where: { id: contractId }, select: { paymentMethodCode: true } }),
    );
    expect(stored?.paymentMethodCode).toBe('0');
  });
});

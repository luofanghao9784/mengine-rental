import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AUTH_CODES } from '@mengine/contracts';
import { encryptPii, hashPassword, hmacBlindIndex, maskPhone, toMoneyStr } from '@mengine/domain-rules';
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
    method: 'GET' | 'POST' | 'PUT' | 'PATCH',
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
        include: { items: true },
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
    expect(rentBills.map((bill) => bill.items.map((item) => item.level2Code))).toEqual([
      ['rent'], ['rent'], ['rent'], ['rent'],
    ]);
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

  describe('#307 编辑月末三个月合同', () => {
    const start = '2026-11-30';
    const end = '2027-02-27';
    const term = { limitYear: 0, limitMonth: 3, limitDay: 0 };
    const companyId = DEMO_IDS.companyAlpha;
    const remark = `${TEST_PREFIX} 原合同备注`;

    async function register(label: string) {
      const room = await createRoom(label);
      const created = await req('POST', '/api/v1/contracts/register-tenant', {
        token: adminToken,
        body: sampleABody(room, 0, { leaseStarttime: start, leaseEndtime: end, ...term, remark,
          otherFees: [{ costName: '物管费', costMethod: 6, costMoney: '86.00' }] }),
      });
      expect(created.status, created.json.error?.message).toBe(201);
      expect(created.json.data.contractExtrasJson).toMatchObject({ ...term, remark });
      return { ...room, id: created.json.data.id as string };
    }

    async function snapshot(id: string) {
      return tenantPrisma.withTenant(companyId, async (tx) => {
        const { contractStart, contractEnd, contractExtrasJson, depositMoney, otherExpensesSnapshot } =
          await tx.contractTreaty.findUniqueOrThrow({ where: { id } });
        const stages = await tx.contractRentStage.findMany({ where: { contractId: id }, orderBy: { payCount: 'asc' } });
        const bills = await tx.financeBill.findMany({
          where: { contractId: id }, orderBy: { id: 'asc' },
          select: { id: true, billPeriodStart: true, billPeriodEnd: true, tradeDate: true, receivableAmount: true,
            debtAmount: true, billTerm: true, items: { orderBy: { id: 'asc' } } },
        });
        expect(stages).toHaveLength(1);
        expect(bills).toHaveLength(2);
        return { start: dateOnly(contractStart), end: dateOnly(contractEnd), extras: contractExtrasJson as Record<string, unknown>,
          billing: { stages, bills, depositMoney, otherExpensesSnapshot } };
      });
    }

    async function checkEdit(id: string, method: 'PUT' | 'PATCH', body: Record<string, unknown>,
      expected: { start: string; end: string; term?: typeof term; rejected?: boolean }) {
      const before = await snapshot(id);
      const path = `/api/v1/contracts/${id}`;
      const res = await req(method, method === 'PUT' ? `${path}/tenant` : path, { token: adminToken, body });
      expect(res.status, res.json.error?.message).toBe(expected.rejected ? 400 : 200);
      if (expected.rejected) expect(res.json.error.message).toContain('合同结束日期已锁定');
      const detail = await req('GET', path, { token: adminToken });
      expect(detail.status).toBe(200);
      const after = await snapshot(id);
      const extras: Record<string, unknown> = { ...before.extras, ...expected.term };
      expect(after).toEqual({ start: expected.start, end: expected.end, extras, billing: before.billing });
      expect(detail.json.data).toMatchObject({ contractStart: expected.start, contractEnd: expected.end });
      for (const key of ['limitYear', 'limitMonth', 'limitDay', 'remark']) {
        if (key in extras) expect(detail.json.data.contractExtrasJson[key]).toEqual(extras[key]);
        else expect(detail.json.data.contractExtrasJson).not.toHaveProperty(key);
      }
      if (body.internalRemark) expect(detail.json.data.internalRemark).toBe(body.internalRemark);
    }

    it.each([
      ['只改起日', 'PUT', { leaseStarttime: '2026-11-29' }, '2026-11-29', end, term],
      ['只改止日', 'PATCH', { leaseEndtime: '2027-02-28' },
        start, '2027-02-28', { ...term, limitDay: 1 }],
      ['忽略请求中另一种同止日期限', 'PUT', { leaseStarttime: '2026-11-29', limitMonth: 2, limitDay: 30,
        contractExtrasJson: { limitMonth: 2, limitDay: 30 } }, '2026-11-29', end, term],
      ['重传原日期', 'PATCH', { contractStart: start, contractEnd: end }, start, end, term],
    ] as const)('%s', async (label, method, body, from, to, expectedTerm) => {
      const { id } = await register(label);
      await checkEdit(id, method, body, { start: from, end: to, term: expectedTerm });
    });

    it('只对齐至原止日，不改写期限', async () => {
      const { housingId, id } = await register('对齐');
      const phone = nextPhone();
      await tenantPrisma.withTenant(companyId, async (tx) => {
        await tx.contractTreaty.create({ data: {
          companyId, housingId, storeId: DEMO_IDS.storePudong, businessType: 'WHOLE', rentType: 'LANDLORD_PAYABLE',
          contractNo: `${TEST_PREFIX}-${randomUUID()}`, contractType: 'PAPER_ARCHIVE', contractStatus: 'ACTIVE',
          contractStart: new Date(start), contractEnd: new Date(end), rentPrice: '1000.00',
          propertyAddressSnapshot: `${TEST_PREFIX} 地址`, houseCodeSnapshot: `${TEST_PREFIX} 房号`,
          counterpartyNameSnapshot: `${TEST_PREFIX} 房东`, counterpartyPhoneEncrypted: encryptPii(phone),
          counterpartyPhoneHash: hmacBlindIndex(phone), counterpartyPhoneMasked: maskPhone(phone),
        } });
        expect(await tx.contractTreaty.count({ where: { housingId, rentType: 'LANDLORD_PAYABLE', deletedAt: null } })).toBe(1);
      });
      await checkEdit(id, 'PUT', { alignLandlord: true }, { start, end, term });
    });

    it('延期后的旧期限不回填，真实改期时先验原日期', async () => {
      const { id } = await register('延期');
      await tenantPrisma.withTenant(companyId, (tx) => tx.contractTreaty.update({ where: { id },
        data: { contractEnd: new Date('2027-02-28'), version: { increment: 1 } } }));
      await checkEdit(id, 'PUT', { internalRemark: `${TEST_PREFIX} 延期备注` }, { start, end: '2027-02-28' });
      await checkEdit(id, 'PUT', { leaseEndtime: end }, { start, end, term: { limitYear: 0, limitMonth: 2, limitDay: 29 } });
    });

    it.each(['UPDATE', 'PERFECT'])('%s 未改日期保留缺键', async (mode) => {
      const { id } = await register(mode);
      await tenantPrisma.withTenant(companyId, (tx) => tx.contractTreaty.update({ where: { id }, data: { contractExtrasJson: { remark } } }));
      await checkEdit(id, 'PUT', { mode }, { start, end });
    });

    it('完善拒绝改期', async () => {
      const { id } = await register('完善');
      await checkEdit(id, 'PUT', { mode: 'PERFECT', leaseEndtime: '2027-02-28' }, { start, end, rejected: true });
    });
  });

  describe('#278 登记试算与周期应收', () => {
    const companyId = DEMO_IDS.companyAlpha;
    const fee = { costName: '物管费', costMethod: 1, costMoney: '86.00', remark: `${TEST_PREFIX} 物管` };
    const stages = expectedStages.map(({ payCount, startDate, endDate, dueDate }) => ({
      payCount, startDate, endDate, dueDate, freeRentDays: 0, stageAmount: '3000.00',
    }));
    const contracts = '/api/v1/contracts';
    const irregular = stages.map((s) => ({ ...s, stageAmount: `${3100 + s.payCount}.09` }));
    const post = (suffix: string, body: unknown, token = adminToken) => req('POST', contracts + suffix, { token, body });

    async function rejectAll(body: { roomId: string } & Record<string, unknown>, message: RegExp, token = adminToken) {
      for (const endpoint of ['/preview-bills', '/register-tenant', '']) {
        const res = await post(endpoint, body, token);
        expect(res.status, endpoint).toBe(400);
        expect(res.json.error.message).toMatch(message);
      }
      await tenantPrisma.withTenant(companyId, async (tx) => {
        const roomId = body.roomId;
        expect(await tx.contractTreaty.count({ where: { roomId } })).toBe(0);
        expect(await tx.contractRentStage.count({ where: { contract: { roomId } } })).toBe(0);
        expect(await tx.financeBill.count({ where: { roomId } })).toBe(0);
        expect(await tx.financeBillItem.count({ where: { bill: { roomId } } })).toBe(0);
      });
    }

    async function previewAndSave(body: Record<string, unknown>, suffix = '/register-tenant', token = adminToken) {
      const checked = await post('/preview-bills', body, token);
      expect(checked.status, checked.json.error?.message).toBe(200);
      const created = await post(suffix, body, token);
      expect(created.status, created.json.error?.message).toBe(201);
      const contractId: string = created.json.data.id;
      return tenantPrisma.withTenant(companyId, async (tx) => {
        const contract = await tx.contractTreaty.findUniqueOrThrow({ where: { id: contractId } });
        const saved = await tx.contractRentStage.findMany({ where: { contractId }, orderBy: { payCount: 'asc' } });
        const bills = await tx.financeBill.findMany({ where: { contractId }, include: { items: true } });
        const cycles = saved.flatMap((s) => {
          if (!s.generatedBillId) return [];
          const bill = bills.find((b) => b.id === s.generatedBillId)!;
          expect(toMoneyStr(bill.debtAmount)).toBe(toMoneyStr(bill.receivableAmount));
          return [bill];
        });
        expect(bills.filter((b) => b.billTerm !== '押金')).toHaveLength(cycles.length);
        return {
          preview: checked.json.data, saved, cycles, deposit: bills.find((b) => b.billTerm === '押金'),
          snapshot: contract.otherExpensesSnapshot, contractExtrasJson: contract.contractExtrasJson,
        };
      });
    }

    it.each([false, true])('样例 A：租金与费用逐行，合同押金另单；首期抵尽=%s', async (deduct) => {
      const result = await previewAndSave(sampleABody(await createRoom('周期费用'), 0, {
        otherFees: [fee], incomeList: stages, couponAmount: deduct ? '3000.00' : '0.00',
      }));
      const first = deduct ? '86.00' : '3086.00';
      expect(result.preview.stages[0]).toMatchObject({ grossRentAmount: '3000.00', otherFeesAmount: '86.00', stageTotalAmount: first });
      expect(result.saved.map((s) => toMoneyStr(s.stageAmount))).toEqual(stages.map((s) => s.stageAmount));
      expect(result.cycles.map((b) => toMoneyStr(b.receivableAmount))).toEqual([first, '3000.00', '3000.00', '3000.00']);
      expect(result.cycles.map((b) => [dateOnly(b.billPeriodStart), dateOnly(b.billPeriodEnd), dateOnly(b.tradeDate)]))
        .toEqual(stages.map((s) => [s.startDate, s.endDate, s.dueDate]));
      const lines = result.cycles[0].items.map((i) => ({ ...i, amount: toMoneyStr(i.amount) }));
      expect(lines).toHaveLength(2);
      expect(lines).toEqual(expect.arrayContaining([
        expect.objectContaining({ level2Code: 'rent', amount: deduct ? '0.00' : '3000.00' }),
        expect.objectContaining({ level1Code: '57', level2Code: 'tenant_mgmt', amount: '86.00', remark: fee.remark, tradeDirection: 'RECEIVABLE', costBearingParty: 'TENANT' }),
      ]));
      expect([toMoneyStr(result.deposit!.receivableAmount), dateOnly(result.deposit!.billPeriodStart), dateOnly(result.deposit!.billPeriodEnd), dateOnly(result.deposit!.tradeDate)])
        .toEqual(['1000.00', '2026-12-01', '2027-11-30', '2026-12-01']);
    });

    it.each([
      ['无费对照', '/register-tenant', [], '0.00', '3000.00'],
      ['首期收取', '/register-tenant', [fee], '86.00', '3086.00'],
      ['每三个月收取', '/register-tenant', [{ ...fee, costMethod: 6 }], '258.00', '3258.00'],
      ['每三个月收取（通用保存）', '', [{ ...fee, costMethod: 6 }], '258.00', '3258.00'],
    ] as const)('月末三个月快捷租期：%s', async (label, endpoint, otherFees, feeAmount, receivable) => {
      const body = sampleABody(await createRoom(label), 0, {
        leaseStarttime: '2026-11-30', leaseEndtime: '2027-02-27', limitYear: 0, limitMonth: 3, limitDay: 0, otherFees,
      });
      const check = await post('/register-tenant/check', body);
      expect(check.status, check.json.error?.message).toBe(200);
      expect(check.json.data.alignedContractEnd).toBe('2027-02-27');
      const result = await previewAndSave(body, endpoint);
      const extras = result.contractExtrasJson as Record<string, unknown>;
      expect([extras.limitYear, extras.limitMonth, extras.limitDay]).toEqual([0, 3, 0]);
      expect(result.preview.stages.map((s: { otherFeesAmount: string; stageTotalAmount: string }) => [s.otherFeesAmount, s.stageTotalAmount]))
        .toEqual([[feeAmount, receivable]]);
      expect(result.cycles.map((b) => [dateOnly(b.billPeriodStart), dateOnly(b.billPeriodEnd), toMoneyStr(b.receivableAmount)]))
        .toEqual([['2026-11-30', '2027-02-27', receivable]]);
      expect(result.cycles[0].items.filter((i) => i.level2Code === 'tenant_mgmt').map((i) => toMoneyStr(i.amount)))
        .toEqual(otherFees.length ? [feeAmount] : []);
    });

    function legacyBody(room: { housingId: string; roomId: string }) {
      return { ...room, rentType: 'TENANT_RECEIVABLE', businessType: 'WHOLE', counterpartyName: `${TEST_PREFIX} 旧式季付`, counterpartyPhone: nextPhone(),
        contractStart: '2026-12-01', contractEnd: '2027-11-30', rentPrice: '1000.00', depositMoney: '1000.00', paymentMethodCode: 'quarterly', otherFees: [fee] };
    }

    it('旧英文季付仍按季初应收，通用 POST 与核对同表', async () => {
      const result = await previewAndSave(legacyBody(await createRoom('旧式季付')), '');
      expect(result.preview.stages.map((s: { dueDate: string }) => s.dueDate)).toEqual(stages.map((s) => s.startDate));
      expect(result.cycles.map((b) => dateOnly(b.tradeDate))).toEqual(stages.map((s) => s.startDate));
      expect(result.preview.stages[0].stageTotalAmount).toBe('3086.00');
      expect(result.cycles.map((b) => toMoneyStr(b.receivableAmount))).toEqual(['3086.00', '3000.00', '3000.00', '3000.00']);
    });

    it.each(['irregularPayList', 'incomeList', 'rentStages', '多表'])('不规则分期 %s 按期号规范化，保留手填应收日与金额', async (key) => {
      const reversed = [...irregular].reverse();
      const tables = key === '多表' ? { irregularPayList: reversed, incomeList: irregular, rentStages: reversed } : { [key]: reversed };
      const result = await previewAndSave(sampleABody(await createRoom('手填表'), 0, { ...tables, paymentMethod: -1, otherFees: [fee] }));
      const expected = ['3187.09', '3102.09', '3103.09', '3104.09'];
      expect(result.preview.stages.map((s: { stageTotalAmount: string }) => s.stageTotalAmount)).toEqual(expected);
      expect(result.cycles.map((b) => toMoneyStr(b.receivableAmount))).toEqual(expected);
      expect(result.saved.map((s) => [dateOnly(s.dueDate), toMoneyStr(s.stageAmount)])).toEqual(irregular.map((s) => [s.dueDate, s.stageAmount]));
    });

    it.each([
      { irregularPayList: irregular, incomeList: [{ ...irregular[0], stageAmount: '3101.08' }, ...irregular.slice(1)] },
      { incomeList: irregular, rentStages: [{ ...irregular[0], dueDate: '2026-12-02' }, ...irregular.slice(1)] },
      { rentStages: irregular.slice(0, 3) },
      { irregularPayList: [{ ...irregular[0], stageAmount: undefined }, ...irregular.slice(1)] },
      { rentStages: [{ ...irregular[0], endDate: '2027-03-01' }, ...irregular.slice(1)] },
      { incomeList: [{ ...irregular[0], endDate: '2027-02-27' }, ...irregular.slice(1)] },
    ])('不规则分期不完整或冲突时整单拒绝 %#', async (tables) => {
      await rejectAll(sampleABody(await createRoom('无效分期'), 0, { ...tables, paymentMethod: -1, otherFees: [fee] }), /期/);
    });

    it('规则分期不接收与服务端不一致的回传表', async () => {
      await rejectAll(sampleABody(await createRoom('规则冲突'), 0, { incomeList: irregular, otherFees: [fee] }), /期/);
    });

    it('英文 monthly 121 个月：指出第 121 个月未覆盖，不得把尾月费堆进第 120 期', async () => {
      await rejectAll({ ...legacyBody(await createRoom('超长租期')), contractEnd: '2036-12-31', paymentMethodCode: 'monthly',
        otherFees: [{ ...fee, costMethod: 4, costMoney: '10.00' }] }, /2036-12/);
    });

    it.each([
      ['非法金额', { ...fee, costMoney: '86元' }, 3, /物管费.*金额/],
      ['不收费也须先验金额', { ...fee, costMethod: 0, costMoney: '86元' }, 3, /物管费.*金额/],
      ['单期退还', { ...fee, costMethod: 2 }, 0, /物管费.*退还/],
      ['多期退还', { ...fee, costMethod: 2 }, 3, /物管费.*退还/],
      ['无效科目', { ...fee, feeSubjectId: randomUUID() }, 3, /物管费.*科目/],
      ['无效方式', { ...fee, costMethod: '1.5' }, 3, /物管费.*方式/],
    ] as const)('%s 时核对和两个 POST 均拒绝', async (label, row, paymentMethod, message) => {
      await rejectAll(sampleABody(await createRoom(label), 0, { otherFees: [row], paymentMethod }), message);
    });

    it.each(['空白', '零额', '方式0', '同行占位', '同行等价', '分行不同科目', '分行同科目', '同行冲突', '同格式两笔'])('混传：%s', async (kind) => {
      const subjects = await tenantPrisma.withTenant(companyId, (tx) => tx.feeSubject.findMany({ where: { groupCode: '57' } }));
      const management = subjects.find((s) => s.subjectCode === 'tenant_mgmt')!.id;
      const service = subjects.find((s) => s.subjectCode === 'tenant_service')!.id;
      const legacy = { feeSubjectId: management, amount: '20.00' };
      let otherFees: Record<string, unknown>[] = [fee, legacy];
      let expected = '3020.00';
      let feeCount = 1;
      switch (kind) {
        case '空白': otherFees = [{ ...fee, costMoney: '' }, legacy]; break;
        case '零额': otherFees = [{ ...fee, costMoney: '0.00' }, legacy]; break;
        case '方式0': otherFees = [{ ...fee, costMethod: 0 }, legacy]; break;
        case '同行占位': otherFees = [{ ...legacy, ...fee, costMethod: 0 }]; break;
        case '同行等价': otherFees = [{ ...fee, feeSubjectId: management, amount: '86' }]; expected = '3086.00'; break;
        case '分行不同科目': otherFees = [fee, { ...legacy, feeSubjectId: service }]; expected = '3106.00'; feeCount = 2; break;
        case '同行冲突': otherFees = [{ ...fee, ...legacy }]; break;
        case '同格式两笔': otherFees = [fee, fee]; expected = '3172.00'; feeCount = 2; break;
      }
      const body = sampleABody(await createRoom(kind), 0, { otherFees });
      if (kind === '分行同科目' || kind === '同行冲突') return rejectAll(body, /同笔|冲突|同一/);
      const result = await previewAndSave(body);
      expect(result.preview.stages[0].stageTotalAmount).toBe(expected);
      expect(toMoneyStr(result.cycles[0].receivableAmount)).toBe(expected);
      expect(result.cycles[0].items.filter((i) => i.level2Code !== 'rent')).toHaveLength(feeCount);
      expect(result.snapshot).toHaveLength(feeCount);
      if (expected === '3020.00') expect(result.snapshot).toEqual([legacy]);
    });

    it.each([
      { label: '每月收费只生成首张', costMethod: 4, firstOnly: true, start: '2026-12-01', end: '2027-11-30', fees: ['30.00', '30.00', '30.00', '30.00'] },
      { label: '方式3按本系统试算', costMethod: 3, firstOnly: false, start: '2026-12-01', end: '2027-11-30', fees: ['10.00', '0.00', '0.00', '0.00'] },
      { label: '月末起租非整期尾差', costMethod: 4, firstOnly: false, start: '2026-12-31', end: '2027-04-01', fees: ['30.00', '0.67'] },
    ])('$label', async ({ label, costMethod, firstOnly, start, end, fees }) => {
      const result = await previewAndSave(sampleABody(await createRoom(label), 0, {
        leaseStarttime: start, leaseEndtime: end, generateAllStageBills: !firstOnly, otherFees: [{ ...fee, costMethod, costMoney: '10.00' }],
      }));
      expect(result.preview.stages.map((s: { otherFeesAmount: string }) => s.otherFeesAmount)).toEqual(fees);
      expect(result.cycles.map((b) => toMoneyStr(b.receivableAmount))).toEqual(result.preview.stages.slice(0, firstOnly ? 1 : fees.length).map((s: { stageTotalAmount: string }) => s.stageTotalAmount));
      if (firstOnly) {
        expect(toMoneyStr(result.cycles[0].receivableAmount)).toBe('3030.00');
        expect(result.saved.map((s) => Boolean(s.generatedBillId))).toEqual([true, false, false, false]);
      }
    });

    function configuration() {
      return tenantPrisma.withTenant(companyId, async (tx) => ({
        subjects: await tx.feeSubject.findMany({ orderBy: { id: 'asc' } }),
        mappings: await tx.sysDictionaryItem.findMany({ where: { dictCode: 'tenants_other_cost' }, orderBy: { id: 'asc' } }),
      }));
    }

    let registrarId: string | undefined;
    afterAll(async () => {
      if (registrarId) await tenantPrisma.runtime.userAccount.update({ where: { id: registrarId }, data: { status: 'DISABLED' } });
    });

    async function registrationToken() {
      const username = `${TEST_PREFIX}-${randomUUID().slice(0, 8)}`;
      await tenantPrisma.withTenant(companyId, async (tx) => {
        const permission = await tx.platformPermissionCatalog.findFirstOrThrow({ where: { authCode: AUTH_CODES.CONTRACT_TREATY_CREATE } });
        const role = await tx.positionRole.create({ data: { companyId, roleCode: username, roleName: username, dataRange: 'COMPANY',
          permissions: { create: { companyId, permissionId: permission.id, authCode: permission.authCode } } } });
        const phone = nextPhone();
        const user = await tx.userAccount.create({ data: { username, realName: username, phoneEncrypted: encryptPii(phone),
          phoneMasked: maskPhone(phone), phoneHash: hmacBlindIndex(phone), passwordHash: hashPassword(SEED_PASSWORD!) } });
        await tx.companyMember.create({ data: { companyId, userId: user.id, positionId: role.id, departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: DEMO_IDS.storePudong, displayName: username, userNumber: username } });
        registrarId = user.id;
      });
      const login = await req('POST', '/api/v1/auth/login', { body: { account: username, companyId, password: SEED_PASSWORD } });
      expect(login.status).toBe(200);
      return login.json.data.tokens.accessToken as string;
    }

    it('新公司初始化和存量幂等补齐复用同名专科', async () => {
      const id = randomUUID();
      const name = `${TEST_PREFIX}-${id.slice(0, 8)}`;
      // 在单一事务内验证新建、复用、补齐；最后主动回滚隔离整套公司配置。
      const rollback = new Error('回滚测试公司');
      await expect(tenantPrisma.withTenant(id, async (tx) => {
        await tx.company.create({ data: { id, companyCode: name, companyName: name, useStartAt: new Date(), useEndAt: new Date('2030-12-31') } });
        await tx.$executeRaw`SELECT seed_company_defaults(${id}::uuid)`;
        const read = () => tx.feeSubject.findMany({ where: { companyId: id, groupCode: '57', subjectName: { in: ['中介费', '预存费'] } }, orderBy: { subjectName: 'asc' } });
        const initial = await read();
        expect(initial).toHaveLength(2);
        for (const s of initial) expect(s).toMatchObject({ isActive: true, level: 2, tradeDirection: 'RECEIVABLE' });
        await tx.feeSubject.delete({ where: { id: initial[0].id } });
        await tx.feeSubject.update({ where: { id: initial[1].id }, data: { subjectCode: `${TEST_PREFIX}-自配` } });
        await tx.$executeRaw`SELECT seed_tenant_registration_fee_subjects(${id}::uuid)`;
        const repaired = await read();
        expect(repaired.map((s) => s.subjectName)).toEqual(initial.map((s) => s.subjectName));
        expect(repaired[1].id).toBe(initial[1].id);
        await tx.$executeRaw`SELECT seed_tenant_registration_fee_subjects(${id}::uuid)`;
        expect(await read()).toEqual(repaired);
        throw rollback;
      })).rejects.toBe(rollback);
    });

    it('合同创建权限只使用已配置专科；宽带费需维护者单独确认映射', async () => {
      const token = await registrationToken();
      const broadband = await tenantPrisma.withTenant(companyId, (tx) => tx.feeSubject.create({ data: {
        companyId, groupCode: '57', level: 2, subjectCode: `${TEST_PREFIX}-${randomUUID()}`, subjectName: '宽带费', tradeDirection: 'RECEIVABLE',
      } }));
      const before = await configuration();
      const room = await createRoom('宽带费');
      for (const fields of [{}, { feeSubjectId: broadband.id }]) {
        await rejectAll(sampleABody(room, 0, { otherFees: [{ ...fee, costName: '宽带费', ...fields }] }), /宽带费.*维护系统字典与费用科目/, token);
      }
      expect(await configuration()).toEqual(before);
      const mappingUrl = '/api/v1/dictionaries/tenants_other_cost/items';
      const mapping = { itemLabel: '宽带费', itemKey: broadband.id };
      expect((await req('POST', mappingUrl, { token, body: mapping })).status).toBe(403);
      const configured = await req('POST', mappingUrl, { token: adminToken, body: mapping });
      expect(configured.status).toBe(201);
      try {
        await tenantPrisma.withTenant(companyId, (tx) => tx.feeSubject.update({ where: { id: broadband.id }, data: { isActive: false } }));
        const disabled = await configuration();
        await rejectAll(sampleABody(room, 0, { otherFees: [{ ...fee, costName: '宽带费' }] }), /宽带费.*维护系统字典与费用科目/, token);
        expect(await configuration()).toEqual(disabled);
        await tenantPrisma.withTenant(companyId, (tx) => tx.feeSubject.update({ where: { id: broadband.id }, data: { isActive: true } }));
        const ready = await configuration();
        for (const costName of ['宽带费', '中介费', '预存费', '宽带费']) {
          const subjects = ready.subjects.filter((s) => s.isActive && s.groupCode === '57' && s.subjectName === costName);
          expect(subjects).toHaveLength(1);
          const result = await previewAndSave(sampleABody(await createRoom(costName), 0, { otherFees: [{ ...fee, costName }] }), '/register-tenant', token);
          expect(result.cycles[0].items.filter((i) => i.feeSubjectId === subjects[0].id)).toHaveLength(1);
          expect(toMoneyStr(result.cycles[0].receivableAmount)).toBe('3086.00');
        }
        expect(await configuration()).toEqual(ready);
      } finally {
        await tenantPrisma.withTenant(companyId, async (tx) => {
          await tx.sysDictionaryItem.delete({ where: { id: configured.json.data.id } });
          await tx.feeSubject.update({ where: { id: broadband.id }, data: { isActive: false } });
        });
      }
    });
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

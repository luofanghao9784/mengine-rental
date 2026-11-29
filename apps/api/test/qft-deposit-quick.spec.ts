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

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const SEED_PASSWORD = process.env.E2E_SEED_PASSWORD;
if (!SEED_PASSWORD) throw new Error('E2E_SEED_PASSWORD must be set for qft-deposit-quick.spec.ts');

const TEST_PREFIX = '测试-勿用';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ApiResult = { status: number; json: any };

describe('第 6 批 6.4：添加定金 / 快速记账 / 跟进 / 备忘（D11）', () => {
  let app: NestFastifyApplication;
  let tenantPrisma: TenantPrismaService;
  let adminToken = '';
  let feeSubjectId = '';
  let seq = 0;
  const createdHousingIds: string[] = [];
  const createdRoomIds: string[] = [];
  const createdBillIds: string[] = [];
  const createdFlowIds: string[] = [];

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

  async function createRoom(label: string): Promise<{ housingId: string; roomId: string; storeId: string }> {
    seq += 1;
    const created = await req('POST', '/api/v1/housings', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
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
    createdRoomIds.push(roomId);
    return { housingId, roomId, storeId: DEMO_IDS.storePudong };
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

    const subjects = await req('GET', '/api/v1/finance/fee-subjects', { token: adminToken });
    expect(subjects.status).toBe(200);
    expect(Array.isArray(subjects.json.data)).toBe(true);
    feeSubjectId = subjects.json.data[0]?.id as string;
    expect(feeSubjectId).toBeTruthy();
  });

  afterAll(async () => {
    if (tenantPrisma) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        if (createdBillIds.length > 0) {
          await tx.financeFlowAllocation.deleteMany({ where: { billId: { in: createdBillIds } } });
          await tx.financeBillItem.deleteMany({ where: { billId: { in: createdBillIds } } });
          await tx.roomDepositRecord.deleteMany({ where: { billId: { in: createdBillIds } } });
          await tx.financeBill.deleteMany({ where: { id: { in: createdBillIds } } });
        }
        if (createdFlowIds.length > 0) {
          await tx.financeFlowRecord.deleteMany({ where: { id: { in: createdFlowIds } } });
        }
        if (createdRoomIds.length > 0) {
          await tx.roomDepositRecord.deleteMany({ where: { roomId: { in: createdRoomIds } } });
          await tx.roomFollowUpRecord.deleteMany({ where: { roomId: { in: createdRoomIds } } });
          await tx.roomMemoReminder.deleteMany({ where: { roomId: { in: createdRoomIds } } });
          await tx.room.deleteMany({ where: { id: { in: createdRoomIds } } });
        }
        if (createdHousingIds.length > 0) {
          await tx.housing.deleteMany({ where: { id: { in: createdHousingIds } } });
        }
      });
    }
    await app?.close();
  });

  it('添加定金：字段落库、应收定金单金额与锁房口径一致', async () => {
    const room = await createRoom('deposit');
    const res = await req('POST', `/api/v1/rooms/${room.roomId}/deposit-records`, {
      token: adminToken,
      body: {
        depositAmount: '1500.00',
        depositAt: '2026-11-29T10:00:00.000Z',
        validUntil: '2026-12-02',
        paymentMode: 'ONLINE',
        customerName: `${TEST_PREFIX}客户`,
        idType: '身份证',
        idNumber: '310101199001011234',
        contractStart: '2026-12-05',
        customerPhone: '13900020001',
        leaseTermCode: 'ONE_YEAR',
        agreedRent: '2800.00',
        paymentMethodCode: 'quarterly',
        agreedDeposit: '5600.00',
        salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
        giftDays: 3,
        contractEnd: '2027-12-04',
        remark: `${TEST_PREFIX}定金备注`,
      },
    });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect(res.json.data.depositAmount).toBe('1500.00');
    expect(res.json.data.onlinePaymentIntegrated).toBe(false);
    const billId = res.json.data.billId as string;
    const depositId = res.json.data.id as string;
    createdBillIds.push(billId);

    const record = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.roomDepositRecord.findUniqueOrThrow({ where: { id: depositId } }),
    );
    expect(toMoneyStr(record.depositAmount)).toBe('1500.00');
    expect(record.paymentMode).toBe('ONLINE');
    expect(record.customerName).toBe(`${TEST_PREFIX}客户`);
    expect(record.idNumberMasked).toContain('1234');
    expect(record.idNumberEncrypted).toBeTruthy();
    expect(toMoneyStr(record.agreedRent)).toBe('2800.00');
    expect(toMoneyStr(record.agreedDeposit)).toBe('5600.00');

    const bill = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financeBill.findUniqueOrThrow({ where: { id: billId } }),
    );
    expect(bill.sourceType).toBe('DEPOSIT_EARNEST');
    expect(toMoneyStr(bill.receivableAmount)).toBe('1500.00');
    expect(toMoneyStr(bill.debtAmount)).toBe('1500.00');
    expect(toMoneyStr(bill.realAmount)).toBe('0.00');
    const dbRoom = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.room.findUniqueOrThrow({ where: { id: room.roomId } }),
    );
    expect(dbRoom.leaseState).toBe('RESERVED');
  });

  it('快速记账「保存（不生成流水）」：账单实收更新、剩余待收付正确、无流水', async () => {
    const room = await createRoom('quick-no-flow');
    const res = await req('POST', `/api/v1/rooms/${room.roomId}/quick-accounting`, {
      token: adminToken,
      body: {
        businessType: 'WHOLE',
        counterpartyType: 'TENANT',
        propertyAddress: `${TEST_PREFIX}小区 1栋 0101`,
        counterpartyName: `${TEST_PREFIX}租客`,
        storeId: room.storeId,
        phone: '13900020002',
        billPeriod: '2026-12',
        settled: true,
        tradeDate: '2026-12-01',
        entryDate: '2026-12-02',
        paymentMethodCode: 'cash',
        imageUrls: [],
        remark: `${TEST_PREFIX}快速记账不生成流水`,
        rows: [
          {
            direction: 'RECEIVABLE',
            feeSubjectId,
            reason: `${TEST_PREFIX}房租`,
            receivableAmount: '1200.00',
            realAmount: '1000.00',
          },
        ],
        generateFlow: false,
      },
    });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect(res.json.data.totalReceivable).toBe('1200.00');
    expect(res.json.data.totalReal).toBe('1000.00');
    expect(res.json.data.remaining).toBe('200.00');
    expect(res.json.data.flowIds).toEqual([]);
    const billId = res.json.data.billIds[0] as string;
    createdBillIds.push(billId);

    const bill = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financeBill.findUniqueOrThrow({ where: { id: billId } }),
    );
    expect(toMoneyStr(bill.realAmount)).toBe('1000.00');
    expect(toMoneyStr(bill.debtAmount)).toBe('200.00');
    expect(bill.billStatus).toBe('PARTIAL');
    const allocationCount = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financeFlowAllocation.count({ where: { billId } }),
    );
    expect(allocationCount).toBe(0);
  });

  it('快速记账「保存（生成流水）」：收/支两行分别落账单并生成实收付流水', async () => {
    const room = await createRoom('quick-flow');
    const res = await req('POST', `/api/v1/rooms/${room.roomId}/quick-accounting`, {
      token: adminToken,
      body: {
        businessType: 'JOINT',
        counterpartyType: 'OTHER',
        propertyAddress: `${TEST_PREFIX}小区 1栋 0102`,
        counterpartyName: `${TEST_PREFIX}往来对象`,
        storeId: room.storeId,
        settled: true,
        tradeDate: '2026-12-01',
        entryDate: '2026-12-02',
        paymentMethodCode: 'bank_transfer',
        imageUrls: [],
        remark: `${TEST_PREFIX}快速记账生成流水`,
        rows: [
          {
            direction: 'RECEIVABLE',
            feeSubjectId,
            reason: `${TEST_PREFIX}收入`,
            receivableAmount: '800.00',
            realAmount: '800.00',
          },
          {
            direction: 'PAYABLE',
            feeSubjectId,
            reason: `${TEST_PREFIX}支出`,
            receivableAmount: '200.00',
            realAmount: '200.00',
          },
        ],
        generateFlow: true,
      },
    });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect(res.json.data.totalReceivable).toBe('1000.00');
    expect(res.json.data.totalReal).toBe('1000.00');
    expect(res.json.data.remaining).toBe('0.00');
    expect(res.json.data.billIds).toHaveLength(2);
    expect(res.json.data.flowIds).toHaveLength(2);
    createdBillIds.push(...(res.json.data.billIds as string[]));
    createdFlowIds.push(...(res.json.data.flowIds as string[]));

    for (const billId of res.json.data.billIds as string[]) {
      const bill = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.financeBill.findUniqueOrThrow({ where: { id: billId } }),
      );
      expect(bill.billStatus).toBe('SETTLED');
      expect(toMoneyStr(bill.debtAmount)).toBe('0.00');
      const allocations = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.financeFlowAllocation.count({ where: { billId } }),
      );
      expect(allocations).toBe(1);
    }
  });

  it('快速记账：结算失败时整笔回滚，不残留账单、明细、流水与流水分摊', async () => {
    const room = await createRoom('quick-rollback');
    const ruleKey = `${TEST_PREFIX}-quick-rollback-picture-set`;
    const failAmount = '6543.21';
    const failDate = '2031-03-15';
    const counterpartyName = `${TEST_PREFIX}回滚租客`;

    // 使用真实的财务风控规则「记账/平账必填凭证图片」+ 空凭证，触发结算内部校验失败：
    // 此时收/支两张账单与账单明细已在事务内写入，结算尚未成功提交。
    const rule = await req('PUT', `/api/v1/rules/COMPANY/${DEMO_IDS.companyAlpha}`, {
      token: adminToken,
      body: { ruleDomain: 'FINANCE_POLICY', ruleKey, rulePayload: { pictureSet: true } },
    });
    expect([200, 201]).toContain(rule.status);

    try {
      const flowCountBefore = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.financeFlowRecord.count({
          where: { tradeAmount: failAmount, transactionAt: new Date(`${failDate}T00:00:00.000Z`) },
        }),
      );
      expect(flowCountBefore).toBe(0);

      const res = await req('POST', `/api/v1/rooms/${room.roomId}/quick-accounting`, {
        token: adminToken,
        body: {
          businessType: 'JOINT',
          counterpartyType: 'OTHER',
          propertyAddress: `${TEST_PREFIX}小区 1栋 0201`,
          counterpartyName,
          storeId: room.storeId,
          settled: true,
          tradeDate: failDate,
          entryDate: failDate,
          paymentMethodCode: 'bank_transfer',
          imageUrls: [],
          remark: `${TEST_PREFIX}快速记账回滚`,
          rows: [
            {
              direction: 'RECEIVABLE',
              feeSubjectId,
              reason: `${TEST_PREFIX}回滚收入`,
              receivableAmount: '4000.00',
              realAmount: '0.00',
            },
            {
              direction: 'PAYABLE',
              feeSubjectId,
              reason: `${TEST_PREFIX}回滚支出`,
              receivableAmount: failAmount,
              realAmount: failAmount,
            },
          ],
          generateFlow: true,
        },
      });
      expect(res.status, JSON.stringify(res.json)).toBe(400);
      expect(String(res.json.error?.message ?? '')).toContain('凭证');

      // 两张账单、账单明细、流水与流水分摊都不得残留。
      const bills = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.financeBill.findMany({
          where: { roomId: room.roomId, counterpartyName },
          select: { id: true, tradeDirection: true },
        }),
      );
      expect(bills).toEqual([]);

      const billItemCount = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.financeBillItem.count({ where: { bill: { roomId: room.roomId } } }),
      );
      expect(billItemCount).toBe(0);

      const allocationCount = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.financeFlowAllocation.count({ where: { bill: { roomId: room.roomId } } }),
      );
      expect(allocationCount).toBe(0);

      const residualFlowCount = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.financeFlowRecord.count({
          where: {
            OR: [
              { allocations: { some: { bill: { roomId: room.roomId } } } },
              { tradeAmount: failAmount, transactionAt: new Date(`${failDate}T00:00:00.000Z`) },
            ],
          },
        }),
      );
      expect(residualFlowCount).toBe(0);
    } finally {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.businessRuleConfig.deleteMany({ where: { ruleKey } }),
      );
    }
  });

  it('快速记账「保存（不生成流水）」中途失败时整笔回滚，不残留账单、明细与流水', async () => {
    const room = await createRoom('quick-no-flow-rollback');
    const missingFeeSubjectId = '00000000-0000-4000-8000-000000000099';

    // 第一张应收账单及其实收标记已写入事务，第二张应付账单用不存在的费用科目触发失败。
    const res = await req('POST', `/api/v1/rooms/${room.roomId}/quick-accounting`, {
      token: adminToken,
      body: {
        businessType: 'JOINT',
        counterpartyType: 'OTHER',
        propertyAddress: `${TEST_PREFIX}小区 1栋 0301`,
        counterpartyName: `${TEST_PREFIX}不生成流水回滚`,
        storeId: room.storeId,
        settled: true,
        tradeDate: '2031-04-20',
        entryDate: '2031-04-20',
        paymentMethodCode: 'cash',
        imageUrls: [],
        remark: `${TEST_PREFIX}不生成流水回滚`,
        rows: [
          {
            direction: 'RECEIVABLE',
            feeSubjectId,
            reason: `${TEST_PREFIX}回滚收入`,
            receivableAmount: '3000.00',
            realAmount: '3000.00',
          },
          {
            direction: 'PAYABLE',
            feeSubjectId: missingFeeSubjectId,
            reason: `${TEST_PREFIX}回滚支出`,
            receivableAmount: '1200.00',
            realAmount: '1200.00',
          },
        ],
        generateFlow: false,
      },
    });
    expect(res.status, JSON.stringify(res.json)).toBe(400);
    expect(res.json.error?.message).toBe(
      'Unknown feeSubjectId 00000000-0000-4000-8000-000000000099',
    );

    const bills = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financeBill.findMany({ where: { roomId: room.roomId }, select: { id: true } }),
    );
    expect(bills).toEqual([]);
    const billItemCount = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financeBillItem.count({ where: { bill: { roomId: room.roomId } } }),
    );
    expect(billItemCount).toBe(0);
    const flowCount = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financeFlowRecord.count({
        where: { allocations: { some: { bill: { roomId: room.roomId } } } },
      }),
    );
    expect(flowCount).toBe(0);
    const allocationCount = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financeFlowAllocation.count({ where: { bill: { roomId: room.roomId } } }),
    );
    expect(allocationCount).toBe(0);
  });

  it('添加跟进：400 字上限、六项事项、录音/图片附件落库', async () => {
    const room = await createRoom('follow');
    const tooLong = '测'.repeat(401);
    const rejected = await req('POST', `/api/v1/rooms/${room.roomId}/follow-ups`, {
      token: adminToken,
      body: { followType: 'LANDLORD_RENEW', content: tooLong, imageUrls: [] },
    });
    expect(rejected.status).toBe(400);

    const accepted = await req('POST', `/api/v1/rooms/${room.roomId}/follow-ups`, {
      token: adminToken,
      body: {
        followType: 'BUTLER_PATROL',
        content: '测'.repeat(400),
        audioUrl: '/api/v1/media/files/demo/audio.mp3',
        imageUrls: ['/api/v1/media/files/demo/one.png', '/api/v1/media/files/demo/two.png'],
      },
    });
    expect(accepted.status, JSON.stringify(accepted.json)).toBe(201);
    expect(accepted.json.data.followType).toBe('BUTLER_PATROL');
    const record = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.roomFollowUpRecord.findUniqueOrThrow({ where: { id: accepted.json.data.id as string } }),
    );
    expect(record.content.length).toBe(400);
    expect(record.audioUrl).toBe('/api/v1/media/files/demo/audio.mp3');
    expect(record.imageUrls).toEqual([
      '/api/v1/media/files/demo/one.png',
      '/api/v1/media/files/demo/two.png',
    ]);

    const detail = await req('GET', `/api/v1/qft-replica/rooms/${room.roomId}/detail-modal`, {
      token: adminToken,
    });
    expect(detail.status).toBe(200);
    const row = detail.json.data.followUps.find((item: { id: string }) => item.id === accepted.json.data.id);
    expect(row.followTarget).toBe('房间');
    expect(row.audio).toBe('已上传');
    expect(row.image).toBe('已上传 2 张');
  });

  it('添加备忘：400 字上限、登记只读字段由服务端补齐', async () => {
    const room = await createRoom('memo');
    const rejected = await req('POST', `/api/v1/rooms/${room.roomId}/memos`, {
      token: adminToken,
      body: {
        title: `${TEST_PREFIX}备忘`,
        content: '测'.repeat(401),
        remindAt: new Date().toISOString(),
        priority: 'NORMAL',
      },
    });
    expect(rejected.status).toBe(400);

    const accepted = await req('POST', `/api/v1/rooms/${room.roomId}/memos`, {
      token: adminToken,
      body: {
        title: `${TEST_PREFIX}备忘`,
        content: '测'.repeat(400),
        remindAt: new Date().toISOString(),
        priority: 'NORMAL',
      },
    });
    expect(accepted.status, JSON.stringify(accepted.json)).toBe(201);
    expect((accepted.json.data.content as string).length).toBe(400);
    expect(accepted.json.data.creatorName).toBeTruthy();
  });
});

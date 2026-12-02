import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { resolveTenantFromBearer } from '../src/common/resolve-tenant-bearer';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { FinanceService } from '../src/modules/finance/finance.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const companyId = DEMO_IDS.companyAlpha;
const tag = `b113a-${randomUUID().slice(0, 8)}`;

function latch() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, promise };
}

function responseOf(error: unknown) {
  return (error as { getResponse?: () => unknown }).getResponse?.();
}

describe('issue#172 账单改价与删除须在实际写回时复核版本', () => {
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  let finance: FinanceService;
  let adminToken = '';
  let tenant: Awaited<ReturnType<typeof resolveTenantFromBearer>>;
  let storeId = '';
  let housingId = '';
  let roomId = '';
  let subjectId = '';
  let subjectGroupCode = '';
  let subjectCode = '';
  let billSeq = 0;
  let originalFinancePolicy: Prisma.JsonValue | undefined;

  async function login() {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        account: 'admin@demo.local',
        password: 'DemoPass123!',
        companyId,
      }),
    });
    expect(res.statusCode).toBe(200);
    return res.json().data.tokens.accessToken as string;
  }

  function createBill(code: string) {
    billSeq += 1;
    return prisma.withTenant(companyId, async (tx) => {
      const tradeDate = new Date('2032-06-01T00:00:00.000Z');
      return tx.financeBill.create({
        data: {
          companyId,
          storeId,
          housingId,
          roomId,
          billCode: `${tag}-${code}-${billSeq}`,
          sourceType: 'MANUAL_ENTRY',
          tradeDirection: 'RECEIVABLE',
          counterpartyType: 'TENANT',
          counterpartyName: `测试-勿用账单版本 ${code}`,
          tradeDate,
          receivableAmount: '100.00',
          realAmount: '0.00',
          debtAmount: '100.00',
          billStatus: 'PENDING',
          items: {
            create: {
              companyId,
              billItemCode: `${tag}-${code}-${billSeq}-1`,
              feeSubjectId: subjectId,
              level1Code: subjectGroupCode,
              level2Code: subjectCode,
              tradeDirection: 'RECEIVABLE',
              itemTradeDate: tradeDate,
              amount: '100.00',
            },
          },
        },
        include: { items: true },
      });
    });
  }

  function readBill(billId: string) {
    return prisma.withTenant(companyId, (tx) =>
      tx.financeBill.findUniqueOrThrow({
        where: { id: billId },
        include: {
          items: true,
          flowAllocations: { include: { flow: true } },
        },
      }),
    );
  }

  /**
   * 让第一笔改价/删除事务在预读之后暂停，待第二笔收款提交后再恢复。
   * 旧实现只按账单 ID 写回，会覆盖收款后的余额；本用例要求实际写回复核版本。
   */
  async function overlapBillRead<T, U>(
    billId: string,
    first: () => Promise<T>,
    second: () => Promise<U>,
  ) {
    const read = latch();
    const resume = latch();
    let paused = false;
    const withTenant = prisma.withTenant.bind(prisma);
    const spy = vi.spyOn(prisma, 'withTenant').mockImplementation((id, work) =>
      withTenant(id, (tx) => {
        const bills = new Proxy(tx.financeBill, {
          get(target, key, receiver) {
            if (key !== 'findFirst') return Reflect.get(target, key, receiver);
            return async (args: Prisma.FinanceBillFindFirstArgs) => {
              const bill = await target.findFirst(args);
              if (!paused && bill?.id === billId) {
                paused = true;
                read.open();
                await resume.promise;
              }
              return bill;
            };
          },
        });
        return work(
          new Proxy(tx, {
            get(target, key, receiver) {
              return key === 'financeBill' ? bills : Reflect.get(target, key, receiver);
            },
          }),
        );
      }),
    );

    try {
      const started = first();
      await Promise.race([read.promise, started]);
      expect(paused).toBe(true);
      return await Promise.all([started.catch((error) => error), second().finally(resume.open)]);
    } finally {
      resume.open();
      spy.mockRestore();
    }
  }

  const payment = {
    tradeAmount: '30.00',
    paymentMethodCode: 'cash',
    evidencePictureUrls: [] as string[],
    transactionAt: '2032-06-01T12:00:00.000Z',
  };

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), {
      logger: false,
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(TenantPrismaService);
    finance = app.get(FinanceService);
    adminToken = await login();
    tenant = await resolveTenantFromBearer(prisma, `Bearer ${adminToken}`, randomUUID());
    expect(tenant?.companyId).toBe(companyId);

    await prisma.withTenant(companyId, async (tx) => {
      const community = await tx.propertyCommunity.findUniqueOrThrow({
        where: { id: DEMO_IDS.communityAlpha1 },
        select: { cityId: true },
      });
      const crowdStoreId = DEMO_IDS.storePudong;
      const housing = await tx.housing.create({
        data: {
          companyId,
          storeId: crowdStoreId,
          communityId: DEMO_IDS.communityAlpha1,
          businessType: 'WHOLE',
          houseCode: `${tag}-H`,
          doorNumber: '测试-勿用 1栋101',
          creatorMemberId: DEMO_IDS.memberAlphaAdmin,
        },
      });
      const room = await tx.room.create({
        data: {
          companyId,
          storeId: crowdStoreId,
          housingId: housing.id,
          businessType: 'WHOLE',
          houseCode: `${tag}-R`,
          roomNumber: '101',
          pricingAmount: '2800.00',
          leaseState: 'VACANT',
          creatorMemberId: DEMO_IDS.memberAlphaAdmin,
        },
      });
      const subject = await tx.feeSubject.findFirstOrThrow({
        where: { groupCode: '121', subjectCode: 'rent' },
        select: { id: true, groupCode: true, subjectCode: true },
      });
      storeId = crowdStoreId;
      housingId = housing.id;
      roomId = room.id;
      subjectId = subject.id;
      subjectGroupCode = subject.groupCode;
      subjectCode = subject.subjectCode;
      expect(community.cityId).toBeTruthy();

      // 默认种子开启「禁止修改应收 / 禁止直接删除」，本用例聚焦版本并发，需先放开产品路径。
      const policyWhere = {
        companyId_scopeType_scopeId_ruleDomain_ruleKey: {
          companyId,
          scopeType: 'COMPANY',
          scopeId: companyId,
          ruleDomain: 'FINANCE_POLICY',
          ruleKey: 'finance_controls',
        },
      } satisfies Prisma.BusinessRuleConfigWhereUniqueInput;
      const policy = await tx.businessRuleConfig.findUniqueOrThrow({ where: policyWhere });
      originalFinancePolicy = policy.rulePayload;
      await tx.businessRuleConfig.update({
        where: policyWhere,
        data: {
          rulePayload: {
            ...(policy.rulePayload as Prisma.JsonObject),
            noUpdateMoney: false,
            forbidModifyReceivable: false,
            directDeleteFinance: true,
            forbidDirectDeleteFlow: false,
          },
        },
      });
    });
  });

  afterAll(async () => {
    if (originalFinancePolicy !== undefined) {
      await prisma.withTenant(companyId, (tx) =>
        tx.businessRuleConfig.update({
          where: {
            companyId_scopeType_scopeId_ruleDomain_ruleKey: {
              companyId,
              scopeType: 'COMPANY',
              scopeId: companyId,
              ruleDomain: 'FINANCE_POLICY',
              ruleKey: 'finance_controls',
            },
          },
          data: { rulePayload: originalFinancePolicy as Prisma.InputJsonValue },
        }),
      );
    }
    await app?.close();
  });

  it('改价先读到应收 100/实收 0，收款 30 后旧改价 409 回滚，再按最新版本改为 120 时欠款为 90', async () => {
    const bill = await createBill('UPDATE');
    const [stale, settled] = await overlapBillRead(
      bill.id,
      () =>
        finance
          .updateBill(tenant!, bill.id, { receivableAmount: '120.00', version: bill.version })
          .catch((error) => error),
      () => finance.settleBill(tenant!, bill.id, randomUUID(), { ...payment, version: bill.version }),
    );

    expect(responseOf(stale)).toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(settled).toBeTruthy();

    const afterPayment = await readBill(bill.id);
    expect(afterPayment.receivableAmount.toFixed(2)).toBe('100.00');
    expect(afterPayment.realAmount.toFixed(2)).toBe('30.00');
    expect(afterPayment.debtAmount.toFixed(2)).toBe('70.00');
    expect(afterPayment.billStatus).toBe('PARTIAL');
    expect(afterPayment.version).toBe(2);
    expect(afterPayment.items.map((item) => item.realAmount.toFixed(2))).toEqual(['30.00']);
    expect(afterPayment.flowAllocations.map((allocation) => allocation.allocatedAmount.toFixed(2))).toEqual([
      '30.00',
    ]);

    await finance.updateBill(tenant!, bill.id, { receivableAmount: '120.00', version: afterPayment.version });

    const afterReprice = await readBill(bill.id);
    expect(afterReprice.receivableAmount.toFixed(2)).toBe('120.00');
    expect(afterReprice.realAmount.toFixed(2)).toBe('30.00');
    expect(afterReprice.debtAmount.toFixed(2)).toBe('90.00');
    expect(afterReprice.billStatus).toBe('PARTIAL');
    expect(afterReprice.version).toBe(3);
    expect(afterReprice.items.map((item) => item.amount.toFixed(2))).toEqual(['120.00']);
  });

  it('直接删除先读到实收 0，收款 30 后旧删除 409 回滚，账单、流水与分摊保持一致', async () => {
    const bill = await createBill('DELETE');
    const idempotencyKey = randomUUID();
    const [staleDelete, settled] = await overlapBillRead(
      bill.id,
      () =>
        finance
          .deleteBill(tenant!, bill.id, { reason: '测试-勿用并发删除', version: bill.version })
          .catch((error) => error),
      () => finance.settleBill(tenant!, bill.id, idempotencyKey, { ...payment, version: bill.version }),
    );

    expect(responseOf(staleDelete)).toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(settled).toBeTruthy();

    const saved = await readBill(bill.id);
    expect(saved.deletedAt).toBeNull();
    expect(saved.billStatus).toBe('PARTIAL');
    expect(saved.receivableAmount.toFixed(2)).toBe('100.00');
    expect(saved.realAmount.toFixed(2)).toBe('30.00');
    expect(saved.debtAmount.toFixed(2)).toBe('70.00');
    expect(saved.version).toBe(2);
    expect(saved.flowAllocations).toHaveLength(1);
    expect(saved.flowAllocations[0].billId).toBe(bill.id);
    expect(saved.flowAllocations[0].flow.tradeAmount.toFixed(2)).toBe('30.00');

    const flowCount = await prisma.withTenant(
      companyId,
      (tx) => tx.financeFlowRecord.count({ where: { idempotencyKey } }),
    );
    expect(flowCount).toBe(1);
  });
});
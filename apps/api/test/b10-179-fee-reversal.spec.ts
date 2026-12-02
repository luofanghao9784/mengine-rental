import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { toDecimal, toMoneyStr } from '@mengine/domain-rules';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { applyEarnestRefundAccountingInTx } from '../src/modules/property/earnest-deposit.helper';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const SEED_PASSWORD = process.env.E2E_SEED_PASSWORD;
if (!SEED_PASSWORD) throw new Error('E2E_SEED_PASSWORD must be set for b10-179-fee-reversal.spec.ts');

const TEST_PREFIX = '测试-勿用-B10-179';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ApiResult = { status: number; json: any };

describe('第 9 批 9.6 后续 5b：带手续费红冲与作废定金写回（B10-179）', () => {
  let app: NestFastifyApplication;
  let tenantPrisma: TenantPrismaService;
  let adminToken = '';
  let feeSubjectId = '';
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
        'idempotency-key': randomUUID(),
      },
      payload: opts?.body ? JSON.stringify(opts.body) : undefined,
    });
    return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : {} };
  }

  async function getBill(billId: string) {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financeBill.findUniqueOrThrow({ where: { id: billId }, include: { items: true } }),
    );
  }

  async function getFlow(flowId: string) {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financeFlowRecord.findUniqueOrThrow({ where: { id: flowId } }),
    );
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
    expect(login.status, JSON.stringify(login.json)).toBe(200);
    adminToken = login.json.data.tokens.accessToken;
    const setCtx = await req('PUT', '/api/v1/auth/work-context', {
      token: adminToken,
      body: { mode: 'COMPANY' },
    });
    expect([200, 201], JSON.stringify(setCtx.json)).toContain(setCtx.status);

    const subjects = await req('GET', '/api/v1/finance/fee-subjects', { token: adminToken });
    expect(subjects.status).toBe(200);
    feeSubjectId = subjects.json.data[0]?.id as string;
    expect(feeSubjectId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  afterAll(async () => {
    if (tenantPrisma) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        if (createdFlowIds.length > 0) {
          await tx.financeFlowAllocation.deleteMany({ where: { flowId: { in: createdFlowIds } } });
          await tx.financeFlowRecord.deleteMany({ where: { id: { in: createdFlowIds } } });
        }
        if (createdBillIds.length > 0) {
          await tx.financeFlowAllocation.deleteMany({ where: { billId: { in: createdBillIds } } });
          await tx.financeBillItem.deleteMany({ where: { billId: { in: createdBillIds } } });
          await tx.financeBill.deleteMany({ where: { id: { in: createdBillIds } } });
        }
      });
    }
    await app?.close();
  });

  it('线上收款 100.00 手续费 0.30：全额红冲后账单与明细实收均为 0.00，欠款按应收恢复', async () => {
    const tradeDate = '2032-07-01';
    const entry = await req('POST', '/api/v1/finance/ledger-entries', {
      token: adminToken,
      body: {
        businessType: 'WHOLE',
        counterpartyType: 'TENANT',
        propertyAddress: `${TEST_PREFIX} 小区 1栋 0701`,
        counterpartyName: `${TEST_PREFIX}手续费红冲租客`,
        storeId: DEMO_IDS.storePudong,
        settled: true,
        tradeDate,
        entryDate: tradeDate,
        paymentMethodCode: 'online_collect',
        imageUrls: [],
        remark: `${TEST_PREFIX}手续费红冲样例`,
        rows: [
          {
            direction: 'RECEIVABLE',
            feeSubjectId,
            detailItem: '租客交房租',
            receivableAmount: '100.00',
            realAmount: '100.00',
          },
        ],
        generateFlow: true,
      },
    });
    expect(entry.status, JSON.stringify(entry.json)).toBe(201);
    expect(entry.json.data.billIds).toHaveLength(1);
    expect(entry.json.data.flowIds).toHaveLength(1);
    const billId = entry.json.data.billIds[0] as string;
    const flowId = entry.json.data.flowIds[0] as string;
    createdBillIds.push(billId);
    createdFlowIds.push(flowId);

    // 记账口径：账单已收与明细分摊记毛额 100.00，流水实收记扣除 3‰ 后的净额 99.70。
    const beforeBill = await getBill(billId);
    const beforeFlow = await getFlow(flowId);
    expect(toMoneyStr(beforeBill.realAmount)).toBe('100.00');
    expect(toMoneyStr(beforeBill.debtAmount)).toBe('0.00');
    expect(toMoneyStr(beforeBill.serviceFeeAmount)).toBe('0.30');
    expect(beforeBill.billStatus).toBe('SETTLED');
    for (const item of beforeBill.items) {
      expect(toMoneyStr(item.realAmount)).toBe('100.00');
    }
    expect(toMoneyStr(beforeFlow.tradeAmount)).toBe('99.70');
    expect(toMoneyStr(beforeFlow.companyServiceFee)).toBe('0.30');

    const beforeDetail = await req('GET', `/api/v1/finance/bills/${billId}`, { token: adminToken });
    expect(beforeDetail.status, JSON.stringify(beforeDetail.json)).toBe(200);
    const beforeFeeRow = (beforeDetail.json.data.items as Array<{ subjectName: string; realAmount: string }>).find(
      (item) => item.subjectName === '信息技术服务费（商户）',
    );
    expect(beforeFeeRow?.realAmount).toBe('-0.30');

    const reversed = await req('POST', `/api/v1/finance/flows/${flowId}/reverse`, {
      token: adminToken,
      body: { reverseReason: `${TEST_PREFIX}带手续费全额冲红`, version: beforeFlow.version },
    });
    expect(reversed.status, JSON.stringify(reversed.json)).toBe(200);
    createdFlowIds.push(reversed.json.data.id as string);

    const afterBill = await getBill(billId);
    // 红冲按原分摊 100.00 冲回，不能因流水净额 99.70 留下 0.30 实收尾巴。
    expect(toMoneyStr(afterBill.realAmount)).toBe('0.00');
    expect(toMoneyStr(afterBill.debtAmount)).toBe('100.00');
    expect(afterBill.billStatus).toBe('PENDING');
    for (const item of afterBill.items) {
      expect(toMoneyStr(item.realAmount)).toBe('0.00');
    }

    // 必须走同一详情接口核对：除数据库明细外，详情接口还会追加手续费行。
    const afterDetail = await req('GET', `/api/v1/finance/bills/${billId}`, { token: adminToken });
    expect(afterDetail.status, JSON.stringify(afterDetail.json)).toBe(200);
    const afterDetailItems = afterDetail.json.data.items as Array<{ subjectName: string; realAmount: string }>;
    const feeRows = afterDetailItems.filter((item) => item.subjectName === '信息技术服务费（商户）');
    expect(feeRows).toHaveLength(1);
    expect(feeRows[0]?.realAmount).toBe('0.00');
    for (const item of afterDetailItems) {
      expect(item.realAmount).toBe('0.00');
    }
  });

  it('已退款作废的定金应收：红冲原收款流水后保持 CANCELLED 终态，不得回到待收', async () => {
    const billId = randomUUID();
    const billCode = `ZD-B10179-${billId.slice(0, 8).toUpperCase()}`;
    const earnestSubject = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.feeSubject.findFirstOrThrow({ where: { groupCode: '121' } }),
    );
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.financeBill.create({
        data: {
          id: billId,
          companyId: DEMO_IDS.companyAlpha,
          billCode,
          storeId: DEMO_IDS.storePudong,
          sourceType: 'DEPOSIT_EARNEST',
          tradeDirection: 'RECEIVABLE',
          counterpartyType: 'TENANT',
          counterpartyName: `${TEST_PREFIX}作废定金客`,
          propertyAddressSnapshot: `${TEST_PREFIX} 小区 1栋 0801`,
          billTerm: '定金 ONE_YEAR',
          tradeDate: new Date('2032-07-02T00:00:00Z'),
          receivableAmount: '100.00',
          realAmount: '0.00',
          debtAmount: '100.00',
          billStatus: 'PENDING',
          items: {
            create: {
              companyId: DEMO_IDS.companyAlpha,
              billItemCode: `ZDMX-B10179-${randomUUID().slice(0, 6).toUpperCase()}`,
              feeSubjectId: earnestSubject.id,
              level1Code: earnestSubject.groupCode,
              level2Code: earnestSubject.subjectCode,
              tradeDirection: 'RECEIVABLE',
              itemTradeDate: new Date('2032-07-02T00:00:00Z'),
              amount: '100.00',
              costBearingParty: 'TENANT',
              remark: `${TEST_PREFIX}模拟已退款作废定金`,
            },
          },
        },
      });
    });
    createdBillIds.push(billId);

    const loaded = await getBill(billId);
    const settled = await req('POST', `/api/v1/finance/bills/${billId}/settle`, {
      token: adminToken,
      body: {
        paymentMethodCode: 'cash',
        tradeAmount: '100.00',
        transactionAt: '2032-07-02T00:00:00.000Z',
        evidencePictureUrls: [],
        version: loaded.version,
      },
    });
    expect(settled.status, JSON.stringify(settled.json)).toBe(200);
    const flowId = settled.json.data.id as string;
    const flowVersion = settled.json.data.version as number;
    createdFlowIds.push(flowId);

    // 退定金“已用额 = 0”路径会把原定金应收整单作废（CANCELLED + isInvalid），
    // 这里复用同一生产写回函数生成该终态，再核对红冲不会把它改回待收。
    const refundOutcome = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const bill = await tx.financeBill.findUniqueOrThrow({ where: { id: billId } });
      return applyEarnestRefundAccountingInTx(
        tx,
        randomUUID(),
        bill,
        {
          receivableAmount: bill.receivableAmount,
          usedAmount: toDecimal(0),
          refundableAmount: bill.receivableAmount,
        },
        bill.receivableAmount,
      );
    });
    expect(refundOutcome).toBe('CANCELLED');
    const voided = await getBill(billId);
    expect(voided.billStatus).toBe('CANCELLED');
    expect(voided.isInvalid).toBe(true);
    expect(toMoneyStr(voided.realAmount)).toBe('100.00');

    const reversed = await req('POST', `/api/v1/finance/flows/${flowId}/reverse`, {
      token: adminToken,
      body: { reverseReason: `${TEST_PREFIX}作废定金原收款冲红`, version: flowVersion },
    });
    expect(reversed.status, JSON.stringify(reversed.json)).toBe(200);
    createdFlowIds.push(reversed.json.data.id as string);

    const afterBill = await getBill(billId);
    expect(afterBill.billStatus).toBe('CANCELLED');
    expect(afterBill.isInvalid).toBe(true);
    expect(toMoneyStr(afterBill.realAmount)).toBe('0.00');
    // 作废终态不因红冲重新产生欠款。
    expect(toMoneyStr(afterBill.debtAmount)).toBe('0.00');
    for (const item of afterBill.items) {
      expect(toMoneyStr(item.realAmount)).toBe('0.00');
    }
  });
});
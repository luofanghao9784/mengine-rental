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
if (!SEED_PASSWORD) throw new Error('E2E_SEED_PASSWORD must be set for finance-ledger77.spec.ts');

const TEST_PREFIX = '测试-勿用';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ApiResult = { status: number; json: any };

describe('第 7 批 7.7：记账弹窗落账与信息技术服务费 3‰（D19 / D20 / D22）', () => {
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
      },
      payload: opts?.body ? JSON.stringify(opts.body) : undefined,
    });
    return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : {} };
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
    expect(setCtx.status).toBe(200);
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

  it('线上收款 2712.80 按 3‰ 四舍五入扣 8.14：账单已收原额、流水实收 2704.66、备注末项为负', async () => {
    const tradeDate = '2031-05-01';
    const entryDate = '2031-05-01';
    const res = await req('POST', '/api/v1/finance/ledger-entries', {
      token: adminToken,
      body: {
        businessType: 'WHOLE',
        counterpartyType: 'TENANT',
        propertyAddress: `${TEST_PREFIX}小区 1栋 0501`,
        counterpartyName: `${TEST_PREFIX}服务费租客`,
        storeId: DEMO_IDS.storePudong,
        settled: true,
        tradeDate,
        entryDate,
        paymentMethodCode: 'online_collect',
        imageUrls: [],
        remark: `${TEST_PREFIX}服务费样例`,
        rows: [
          {
            direction: 'RECEIVABLE',
            feeSubjectId,
            detailItem: '租客交房租',
            reason: '房租或押金类收入/租客交房租',
            receivableAmount: '2712.80',
            realAmount: '2712.80',
          },
        ],
        generateFlow: true,
      },
    });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect(res.json.data.billIds).toHaveLength(1);
    expect(res.json.data.flowIds).toHaveLength(1);
    expect(res.json.data.totalReceivable).toBe('2712.80');
    expect(res.json.data.totalReal).toBe('2704.66');
    const billId = res.json.data.billIds[0] as string;
    const flowId = res.json.data.flowIds[0] as string;
    createdBillIds.push(billId);
    createdFlowIds.push(flowId);

    const bill = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financeBill.findUniqueOrThrow({ where: { id: billId } }),
    );
    // 账单「已收金额」按应收原额。
    expect(toMoneyStr(bill.realAmount)).toBe('2712.80');
    expect(toMoneyStr(bill.debtAmount)).toBe('0.00');
    expect(toMoneyStr(bill.serviceFeeAmount)).toBe('8.14');
    expect(bill.billStatus).toBe('SETTLED');

    const flow = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financeFlowRecord.findUniqueOrThrow({ where: { id: flowId } }),
    );
    // 流水「实收付金额」才是扣费后金额。
    expect(toMoneyStr(flow.tradeAmount)).toBe('2704.66');
    expect(toMoneyStr(flow.companyServiceFee)).toBe('8.14');
    expect(flow.remark).toMatch(/【应收账单】2031-05-01收取.+2704\.66元,/);
    expect(flow.remark?.endsWith('【信息技术服务费（商户）】-8.14元;')).toBe(true);

    const detail = await req('GET', `/api/v1/finance/bills/${billId}`, { token: adminToken });
    expect(detail.status).toBe(200);
    const feeRow = detail.json.data.items.at(-1);
    expect(feeRow.subjectName).toBe('信息技术服务费（商户）');
    expect(feeRow.amount).toBe('-8.14');
    expect(feeRow.remark).toBe('技术服务费比例3‰');

    const summary = await req(
      'GET',
      `/api/v1/finance/bills/balance-summary?startDate=${tradeDate}&endDate=${tradeDate}`,
      { token: adminToken },
    );
    expect(summary.status).toBe(200);
    expect(summary.json.data.income.receivable).toBe('2712.80');
    expect(summary.json.data.income.serviceFee).toBe('8.14');
    expect(summary.json.data.income.summaryReceived).toBe('2704.66');
  });

  it('同额账单用现金收款不扣信息技术服务费，流水实收保持原额', async () => {
    const tradeDate = '2031-05-02';
    const res = await req('POST', '/api/v1/finance/ledger-entries', {
      token: adminToken,
      body: {
        businessType: 'WHOLE',
        counterpartyType: 'TENANT',
        propertyAddress: `${TEST_PREFIX}小区 1栋 0502`,
        counterpartyName: `${TEST_PREFIX}现金租客`,
        storeId: DEMO_IDS.storePudong,
        settled: true,
        tradeDate,
        entryDate: tradeDate,
        paymentMethodCode: 'cash',
        imageUrls: [],
        remark: `${TEST_PREFIX}现金样例`,
        rows: [
          {
            direction: 'RECEIVABLE',
            feeSubjectId,
            receivableAmount: '2712.80',
            realAmount: '2712.80',
          },
        ],
        generateFlow: true,
      },
    });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect(res.json.data.totalReal).toBe('2712.80');
    const billId = res.json.data.billIds[0] as string;
    const flowId = res.json.data.flowIds[0] as string;
    createdBillIds.push(billId);
    createdFlowIds.push(flowId);
    const bill = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financeBill.findUniqueOrThrow({ where: { id: billId } }),
    );
    const flow = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financeFlowRecord.findUniqueOrThrow({ where: { id: flowId } }),
    );
    expect(toMoneyStr(bill.realAmount)).toBe('2712.80');
    expect(toMoneyStr(bill.serviceFeeAmount)).toBe('0.00');
    expect(toMoneyStr(flow.tradeAmount)).toBe('2712.80');
    expect(toMoneyStr(flow.companyServiceFee)).toBe('0.00');
  });
});

import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { encryptPii } from '@mengine/domain-rules';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const companyId = DEMO_IDS.companyAlpha;
const storeId = DEMO_IDS.storeXuhui;
const runTag = `测试-勿用P${randomUUID().slice(0, 8)}`;

describe('代付列表与成功合计口径', () => {
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  let adminToken: string;
  let initialWorkContext: { workScopeMode: 'STORE' | 'CITY' | 'COMPANY'; currentWorkCityId: string | null; currentWorkStoreId: string | null };

  async function request(method: 'GET' | 'POST', route: string, token = adminToken) {
    const response = await app.inject({
      method,
      url: `/api/v1${route}`,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'idempotency-key': randomUUID() },
    });
    return { status: response.statusCode, body: response.body ? response.json() : undefined };
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(TenantPrismaService);

    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { account: 'admin@demo.local', companyId, password: process.env.E2E_SEED_PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    adminToken = login.json().data.tokens.accessToken as string;

    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    initialWorkContext = me.json().data.workContext as typeof initialWorkContext;

    const switchCompany = await app.inject({
      method: 'PUT',
      url: '/api/v1/auth/work-context',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { mode: 'COMPANY' },
    });
    expect(switchCompany.statusCode).toBe(200);

    await prisma.withTenant(companyId, async (tx) => {
      const flow = await tx.financeFlowRecord.create({
        data: {
          companyId,
          storeId,
          serialNumber: `${runTag}-FLOW`,
          tradeDirection: 'PAYABLE',
          paymentMethodCode: 'TEST',
          tradeAmount: '2305.00',
          transactionAt: new Date('2026-11-28T08:00:00Z'),
        },
      });
      await tx.entrustPayoutOrder.createMany({
        data: [
          {
            companyId,
            storeId,
            financeFlowId: flow.id,
            walletId: DEMO_IDS.walletAlpha,
            orderNo: `${runTag}-SUCCESS`,
            batchNo: 'BATCH-TEST-1',
            publicTag: 'PRIVATE_PERSON',
            shouldAmount: '1005.00',
            platformFee: '3.00',
            channelFee: '2.00',
            finalNetAmount: '1000.00',
            payeeName: '测试-勿用 成功收款人',
            bankAccountEncrypted: encryptPii('6222000000000001'),
            bankAccountMasked: '6222****0001',
            bankName: '测试银行',
            orderStatus: 'SUCCESS',
            actualPaidAt: new Date('2026-11-28T09:15:00Z'),
          },
          {
            companyId,
            storeId,
            financeFlowId: flow.id,
            walletId: DEMO_IDS.walletAlpha,
            orderNo: `${runTag}-FAILED`,
            batchNo: 'BATCH-TEST-2',
            publicTag: 'CORPORATE_PUBLIC',
            shouldAmount: '800.00',
            platformFee: '0.00',
            channelFee: '0.00',
            finalNetAmount: '800.00',
            payeeName: '测试-勿用 失败收款人',
            bankAccountEncrypted: encryptPii('6222000000000002'),
            bankAccountMasked: '6222****0002',
            bankName: '测试银行',
            orderStatus: 'BANK_RETURNED_FAILED',
          },
          {
            companyId,
            storeId,
            financeFlowId: flow.id,
            walletId: DEMO_IDS.walletAlpha,
            orderNo: `${runTag}-QUEUED`,
            batchNo: 'BATCH-TEST-3',
            publicTag: 'PRIVATE_PERSON',
            shouldAmount: '500.00',
            platformFee: '1.00',
            channelFee: '1.00',
            finalNetAmount: '498.00',
            payeeName: '测试-勿用 待通知收款人',
            bankAccountEncrypted: encryptPii('6222000000000003'),
            bankAccountMasked: '6222****0003',
            bankName: '测试银行',
            orderStatus: 'QUEUED',
          },
        ],
      });
    });
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.withTenant(companyId, async (tx) => {
        await tx.entrustPayoutOrder.deleteMany({ where: { orderNo: { startsWith: runTag } } });
        await tx.financeFlowRecord.deleteMany({ where: { serialNumber: `${runTag}-FLOW` } });
      });
    }
    if (app && initialWorkContext) {
      const payload =
        initialWorkContext.workScopeMode === 'STORE' && initialWorkContext.currentWorkStoreId
          ? { mode: 'STORE', storeId: initialWorkContext.currentWorkStoreId }
          : initialWorkContext.workScopeMode === 'CITY' && initialWorkContext.currentWorkCityId
            ? { mode: 'CITY', cityId: initialWorkContext.currentWorkCityId }
            : { mode: 'COMPANY' };
      await app.inject({
        method: 'PUT',
        url: '/api/v1/auth/work-context',
        headers: { authorization: `Bearer ${adminToken}` },
        payload,
      });
    }
    if (app) await app.close();
  });

  it('successOnly=true 只汇总成功单，实付=应付+服务费', async () => {
    const result = await request('GET', `/finance/payouts/summary?storeId=${storeId}&successOnly=true`);
    expect(result.status).toBe(200);
    expect(result.body.data).toEqual({
      totalCount: 1,
      totalShouldAmount: '1005.00',
      totalPlatformFee: '3.00',
      totalChannelFee: '2.00',
      totalFinalNetAmount: '1000.00',
      totalBillAmount: '1000.00',
      totalPayableAmount: '1000.00',
      totalPayeeServiceFee: '0.00',
      totalServiceFee: '5.00',
      totalActualAmount: '1005.00',
    });
    const data = result.body.data as { totalPayableAmount: string; totalServiceFee: string; totalActualAmount: string };
    expect(Number(data.totalActualAmount)).toBe(Number(data.totalPayableAmount) + Number(data.totalServiceFee));
  });

  it('不传 successOnly 时保持旧口径，全部状态都汇总', async () => {
    const result = await request('GET', `/finance/payouts/summary?storeId=${storeId}`);
    expect(result.status).toBe(200);
    expect(result.body.data).toEqual({
      totalCount: 3,
      totalShouldAmount: '2305.00',
      totalPlatformFee: '4.00',
      totalChannelFee: '3.00',
      totalFinalNetAmount: '2298.00',
      totalBillAmount: '2298.00',
      totalPayableAmount: '2298.00',
      totalPayeeServiceFee: '0.00',
      totalServiceFee: '7.00',
      totalActualAmount: '2305.00',
    });
  });

  it('列表返回 17 列所需字段，金额关系来自返回字段', async () => {
    const result = await request('GET', `/finance/payouts?storeId=${storeId}&pageSize=100`);
    expect(result.status).toBe(200);
    const items = result.body.data as Array<Record<string, string | null>>;
    const success = items.find((item) => item.orderNo === `${runTag}-SUCCESS`);
    expect(success?.payableAmount).toBe('1000.00');
    expect(success?.serviceFee).toBe('5.00');
    expect(success?.actualAmount).toBe('1005.00');
    expect(success?.billAmount).toBe('1000.00');
    expect(success?.payeeServiceFee).toBe('0.00');
    expect(success?.flowSerialNumber).toBe(`${runTag}-FLOW`);
    expect(success?.orderStatus).toBe('SUCCESS');
    expect(Number(success?.actualAmount)).toBe(Number(success?.payableAmount) + Number(success?.serviceFee));
    expect(items.find((item) => item.orderNo === `${runTag}-FAILED`)?.orderStatus).toBe('BANK_RETURNED_FAILED');
    expect(items.filter((item) => String(item.orderNo).startsWith(runTag))).toHaveLength(3);
  });
});

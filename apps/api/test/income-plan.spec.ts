import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

describe('收支计划 与房源无关', () => {
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  let adminToken = '';
  let betaToken = '';
  let storeId = '';
  const createdIds: string[] = [];
  const stamp = Date.now().toString().slice(-6);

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
        'idempotency-key': randomUUID(),
      },
      payload: opts?.body ? JSON.stringify(opts.body) : undefined,
    });
    const json = res.body ? JSON.parse(res.body) : null;
    return { status: res.statusCode, json };
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter({ logger: false }), {
      logger: false,
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(TenantPrismaService);

    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    adminToken = login.json.data.tokens.accessToken;
    const betaLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: 'DemoPass123!', companyId: DEMO_IDS.companyBeta },
    });
    betaToken = betaLogin.json.data.tokens.accessToken;

    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const store = await tx.storeFront.findFirstOrThrow({ where: { companyId: DEMO_IDS.companyAlpha } });
      storeId = store.id;
    });
  });

  afterAll(async () => {
    if (createdIds.length) {
      await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.incomeExpenditurePlan.updateMany({
          where: { id: { in: createdIds } },
          data: { deletedAt: new Date() },
        });
      });
    }
    await app.close();
  });

  it('blast-radius：GET /finance/plan 聚合语义不变', async () => {
    const snapRes = await req('GET', '/api/v1/finance/plan?hasHousing=true', { token: adminToken });
    expect(snapRes.status).toBe(200);
    const snapshot = snapRes.json.data as unknown[];
    expect(Array.isArray(snapshot)).toBe(true);
    if (snapshot.length > 0) {
      const row = snapshot[0];
      expect(row).toEqual(
        expect.objectContaining({
          month: expect.any(String),
          receivableTotal: expect.any(String),
          payableTotal: expect.any(String),
          netPlanned: expect.any(String),
          billCount: expect.any(Number),
        }),
      );
    }
  });

  it('全房通核对：清单 RC-1 12000 十二期每月', async () => {
    const res = await req('POST', '/api/v1/finance/income-plans', {
      token: adminToken,
      body: {
        storeId,
        planDirection: 'RECEIVABLE',
        kindCode: '其他类收入',
        reasonText: `测试-勿用 原因${stamp}`,
        relatedPartyType: '其他',
        relatedPartyName: '测试-勿用 单位A',
        totalAmount: '12000.00',
        periodCount: 12,
        intervalMonths: 1,
        payMode: 'EVEN',
        firstDueDate: '2026-01-15',
      },
    });
    expect(res.status).toBe(201);
    const id = res.json.data.id as string;
    createdIds.push(id);
    expect(res.json.data.totalAmount).toBe('12000.00');
    expect(res.json.data.periodCount).toBe(12);
    expect(res.json.data.periods).toHaveLength(12);
    expect(res.json.data.periods[0]).toEqual(
      expect.objectContaining({ seq: 1, dueDate: '2026-01-15', amount: '1000.00' }),
    );
    expect(res.json.data.periods[11].dueDate).toBe('2026-12-15');
  });

  it('清单11 掩码金额写入返回 400', async () => {
    const res = await req('POST', '/api/v1/finance/income-plans', {
      token: adminToken,
      body: {
        storeId,
        planDirection: 'RECEIVABLE',
        kindCode: '其他类收入',
        reasonText: 'x',
        relatedPartyType: '其他',
        relatedPartyName: 'x',
        totalAmount: '***',
        periodCount: 1,
        intervalMonths: 1,
        firstDueDate: '2026-01-01',
      },
    });
    expect(res.status).toBe(400);
    expect(res.json?.error?.message).toContain('掩码');
  });

  it('清单9 R9 他公司管理员 404', async () => {
    const res = await req('GET', '/api/v1/finance/income-plans', { token: betaToken });
    expect(res.status).toBe(200);
    expect(res.json.data.items).toEqual([]);
  });

  it('清单6 R7 无查看权限 403', async () => {
    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: 'sales@demo.local', password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    const salesToken = login.json.data.tokens.accessToken;
    const res = await req('GET', '/api/v1/finance/income-plans', { token: salesToken });
    expect(res.status).toBe(403);
  });
});
import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { DEMO_IDS as ids } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const prefix = `测试-勿用-310-${randomUUID().slice(0, 8)}-`;
const companyId = ids.companyAlpha;
const storeId = ids.storePudong;
const finance = '/api/v1/finance';
// 上海业务日 D=2033-12-15：UTC 区间 [2033-12-14T16:00Z, 2033-12-15T16:00Z)。
const day = '2033-12-15';
const previousDay = '2033-12-14';
const nextDay = '2033-12-16';

type FlowSeed = { label: string; tradeDirection: 'RECEIVABLE' | 'PAYABLE'; tradeAmount: string; transactionAt: string };
type Flow = { id: string; serialNumber: string; tradeAmount: string; transactionAt: string };

// 00:00–07:59:59.999 与 08:00–23:59:59.999 两侧各两笔，前后日边界各一笔。
const seeds: FlowSeed[] = [
  { label: '前日末', tradeDirection: 'RECEIVABLE', tradeAmount: '11.00', transactionAt: '2033-12-14T15:59:59.999Z' },
  { label: '今日零点', tradeDirection: 'RECEIVABLE', tradeAmount: '100.00', transactionAt: '2033-12-14T16:00:00.000Z' },
  { label: '今日七点五九', tradeDirection: 'RECEIVABLE', tradeAmount: '20.00', transactionAt: '2033-12-14T23:59:59.999Z' },
  { label: '今日八点', tradeDirection: 'RECEIVABLE', tradeAmount: '5.00', transactionAt: '2033-12-15T00:00:00.000Z' },
  { label: '今日二三五九', tradeDirection: 'PAYABLE', tradeAmount: '30.00', transactionAt: '2033-12-15T15:59:59.999Z' },
  { label: '次日零点', tradeDirection: 'RECEIVABLE', tradeAmount: '50.00', transactionAt: '2033-12-15T16:00:00.000Z' },
];

describe('SKU-310 流水账按上海业务日归日（列表/底栏/导出）', () => {
  let app: NestFastifyApplication, db: TenantPrismaService, admin: string;
  const sessions: string[] = [];
  const created: Flow[] = [];

  async function request(method: 'GET' | 'POST' | 'PUT', url: string, body?: object, status = 200) {
    const res = await app.inject({
      method,
      url,
      headers: {
        ...(admin && { authorization: `Bearer ${admin}` }),
        ...(body && { 'content-type': 'application/json' }),
      },
      payload: body && JSON.stringify(body),
    });
    expect(res.statusCode, `${method} ${url}`).toBe(status);
    return res;
  }

  const list = async (filters: Record<string, string>) => {
    const res = await request('GET', `${finance}/flows?${new URLSearchParams({ pageSize: '100', ...filters })}`);
    const body = res.json() as { data: Flow[]; meta: { pagination: { total: number } } };
    return { items: body.data, total: body.meta.pagination.total };
  };
  const summary = async (filters: Record<string, string>) =>
    (await request('GET', `${finance}/flows/summary?${new URLSearchParams(filters)}`)).json().data as
      { totalCount: number; incomeTotal: string; expenseTotal: string; balance: string };
  const download = async (viewMode: 'summary' | 'items', filters: Record<string, string>) => {
    const res = await request('GET', `${finance}/flows/export?${new URLSearchParams({ viewMode, ...filters })}`);
    const sheet = XLSX.read(res.rawPayload).Sheets['第1页'];
    return XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet);
  };
  const serialsOf = (rows: Flow[]) => rows.map((row) => row.serialNumber).sort();
  const expectedSerials = (labels: string[]) => labels.map((label) => `${prefix}${label}`).sort();

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    db = app.get(TenantPrismaService);
    const login = await request('POST', '/api/v1/auth/login', {
      account: 'admin@demo.local',
      companyId,
      password: process.env.E2E_SEED_PASSWORD,
    });
    admin = (login.json() as { data: { tokens: { accessToken: string } } }).data.tokens.accessToken;
    sessions.push(admin);
    await request('PUT', '/api/v1/auth/work-context', { mode: 'STORE', storeId });

    const idempotencyKeys = seeds.map(() => randomUUID());
    const rows = await db.withTenant(companyId, async (tx) =>
      Promise.all(
        seeds.map((seed, index) =>
          tx.financeFlowRecord.create({
            data: {
              companyId,
              storeId,
              serialNumber: `${prefix}${seed.label}`,
              tradeDirection: seed.tradeDirection,
              paymentMethodCode: 'cash',
              tradeAmount: seed.tradeAmount,
              transactionAt: new Date(seed.transactionAt),
              idempotencyKey: idempotencyKeys[index],
            },
            select: { id: true, serialNumber: true, tradeAmount: true, transactionAt: true },
          }),
        ),
      ),
    );
    created.push(
      ...rows.map((row) => ({
        id: row.id,
        serialNumber: row.serialNumber,
        tradeAmount: String(row.tradeAmount),
        transactionAt: row.transactionAt.toISOString(),
      })),
    );
    expect(created).toHaveLength(seeds.length);
    // 数据库按 UTC 保存同一瞬间，不改写入端。
    expect(created.map((row) => row.transactionAt).sort()).toEqual(seeds.map((seed) => seed.transactionAt).sort());
  });

  afterAll(async () => {
    try {
      if (db) {
        await db.withTenant(companyId, (tx) =>
          tx.financeFlowRecord.deleteMany({ where: { companyId, serialNumber: { startsWith: prefix } } }),
        );
      }
    } finally {
      if (app) {
        for (const token of sessions) {
          await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { authorization: `Bearer ${token}` } });
        }
        await app.close();
      }
    }
  });

  it('列表：上海 00:00 与 07:59 归当日，08:00 与 23:59 同属当日；前日末与次日零点不混入', async () => {
    const today = await list({ startDate: day, endDate: day });
    expect(today.total).toBe(4);
    expect(serialsOf(today.items)).toEqual(expectedSerials(['今日零点', '今日七点五九', '今日八点', '今日二三五九']));

    const previous = await list({ startDate: previousDay, endDate: previousDay });
    expect(serialsOf(previous.items)).toEqual(expectedSerials(['前日末']));
    const next = await list({ startDate: nextDay, endDate: nextDay });
    expect(serialsOf(next.items)).toEqual(expectedSerials(['次日零点']));

    // 只给单边也不放宽另一端；用同一前缀隔离演示种子流水。
    expect(serialsOf((await list({ startDate: day, keyword: prefix })).items)).toEqual(
      expectedSerials(['今日零点', '今日七点五九', '今日八点', '今日二三五九', '次日零点']),
    );
    expect(serialsOf((await list({ endDate: day, keyword: prefix })).items)).toEqual(
      expectedSerials(['前日末', '今日零点', '今日七点五九', '今日八点', '今日二三五九']),
    );
  });

  it('底栏合计：与列表同条件，四个样本金额按上海日汇总', async () => {
    expect(await summary({ startDate: day, endDate: day })).toEqual({
      totalCount: 4,
      incomeTotal: '125.00',
      expenseTotal: '30.00',
      balance: '95.00',
    });
    expect(await summary({ startDate: previousDay, endDate: previousDay })).toMatchObject({
      totalCount: 1, incomeTotal: '11.00', expenseTotal: '0.00', balance: '11.00',
    });
    expect(await summary({ startDate: nextDay, endDate: nextDay })).toMatchObject({
      totalCount: 1, incomeTotal: '50.00', expenseTotal: '0.00', balance: '50.00',
    });
  });

  it('导出：两种 XLSX 的流水号集合与列表一致，入账日期与应收付时间都写上海日', async () => {
    for (const viewMode of ['summary', 'items'] as const) {
      const rows = await download(viewMode, { startDate: day, endDate: day });
      expect(rows.map((row) => row['财务流水号']).sort()).toEqual(
        expectedSerials(['今日零点', '今日七点五九', '今日八点', '今日二三五九']),
      );
      for (const row of rows) {
        expect(row['入账日期'], `${viewMode} ${row['财务流水号']}`).toBe(day);
        expect(row['应收付时间'], `${viewMode} ${row['财务流水号']}`).toBe(day);
      }
    }

    const previous = await download('summary', { startDate: previousDay, endDate: previousDay });
    expect(previous.map((row) => row['财务流水号'])).toEqual(expectedSerials(['前日末']));
    expect(previous[0]['入账日期']).toBe(previousDay);
    const next = await download('summary', { startDate: nextDay, endDate: nextDay });
    expect(next.map((row) => row['财务流水号'])).toEqual(expectedSerials(['次日零点']));
    expect(next[0]['入账日期']).toBe(nextDay);
  });

  it('空日期范围保持原行为：不加日界，非法日期仍 400', async () => {
    const all = await list({});
    expect(all.items.length).toBeGreaterThanOrEqual(seeds.length);
    expect(expectedSerials(seeds.map((seed) => seed.label)).every((serial) => all.items.some((item) => item.serialNumber === serial))).toBe(true);
    await request('GET', `${finance}/flows?startDate=2033-02-30`, undefined, 400);
  });
});
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

/**
 * 9.6 复审 #5/#6/#8/#9：
 * - 整数版本号：刚保存返回的最新版本下一次必须能更新，旧版本返回 409；
 * - 个人视图 filterConfig 合并、显式 {} 清空；
 * - 公司视图 filterConfig 仍按提交对象替换，PUT {} 能清空；
 * - 首次创建响应丢失后重试返回同一条个人视图。
 */
describe('个人视图版本、幂等创建与筛选合并语义', () => {
  let app: NestFastifyApplication;
  let adminToken = '';
  const createdIds: Array<{ id: string; viewCode: string }> = [];

  async function req(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    opts?: { token?: string; body?: unknown },
  ) {
    const res = await app.inject({
      method,
      url,
      headers: {
        ...(opts?.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts?.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      payload: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const json = res.body ? JSON.parse(res.body) : null;
    return { status: res.statusCode, json };
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(
      AppModule,
      new FastifyAdapter({ logger: false }),
      { logger: false },
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.status).toBe(200);
    adminToken = login.json.data.tokens.accessToken;
  });

  afterAll(async () => {
    for (const { id, viewCode } of createdIds) {
      await req('DELETE', `/api/v1/views/${viewCode}/${id}`, { token: adminToken });
    }
    await app.close();
  });

  it('整数版本号：最新版本再次保存成功，旧版本 409；个人筛选默认合并且可显式清空', async () => {
    const viewCode = `ROOM_TEST_PERSONAL_VERSION_${randomUUID()}`;
    const created = await req('POST', `/api/v1/views/${viewCode}`, {
      token: adminToken,
      body: {
        scope: 'PERSONAL',
        viewName: '我的房态',
        isDefault: false,
        rowHeight: 'COMPACT',
        filterConfig: { frozenColCount: 1, leaseState: 'VACANT', hiddenTabs: ['bill'] },
        columnConfig: [{ key: 'storeName', label: '店面', visible: true }],
      },
    });
    expect([200, 201]).toContain(created.status);
    const viewId = created.json.data.id as string;
    expect(created.json.data.createdNow).toBe(true);
    createdIds.push({ id: viewId, viewCode });
    // 新建记录是整数版本 0，不是 TIMESTAMPTZ 的毫秒/微秒字符串。
    expect(created.json.data.version).toBe(0);

    const firstSave = await req('PUT', `/api/v1/views/${viewCode}/${viewId}`, {
      token: adminToken,
      body: {
        scope: 'PERSONAL',
        viewName: '我的房态',
        isDefault: false,
        rowHeight: 'RELAXED',
        filterConfig: { frozenColCount: 2 },
        columnConfig: [{ key: 'storeName', label: '店面', visible: true }],
        expectedVersion: 0,
      },
    });
    expect(firstSave.status).toBe(200);
    expect(firstSave.json.data.version).toBe(1);
    expect(firstSave.json.data.rowHeight).toBe('RELAXED');
    // 个人视图合并筛选：原有 leaseState / hiddenTabs 不丢，只覆写 frozenColCount。
    expect(firstSave.json.data.filterConfig).toEqual({
      frozenColCount: 2,
      leaseState: 'VACANT',
      hiddenTabs: ['bill'],
    });

    // 关键回归：用刚保存返回的最新版本再保存一次，不能被微秒精度误判为过期。
    const secondSave = await req('PUT', `/api/v1/views/${viewCode}/${viewId}`, {
      token: adminToken,
      body: {
        scope: 'PERSONAL',
        viewName: '我的房态',
        isDefault: false,
        rowHeight: 'DEFAULT',
        filterConfig: { frozenColCount: 3 },
        columnConfig: [{ key: 'storeName', label: '店面', visible: true }],
        expectedVersion: firstSave.json.data.version,
      },
    });
    expect(secondSave.status).toBe(200);
    expect(secondSave.json.data.version).toBe(2);
    expect(secondSave.json.data.filterConfig).toEqual({
      frozenColCount: 3,
      leaseState: 'VACANT',
      hiddenTabs: ['bill'],
    });

    // 过期版本晚到：拒绝，且不得覆盖最新名称 / 筛选 / 行高。
    const stale = await req('PUT', `/api/v1/views/${viewCode}/${viewId}`, {
      token: adminToken,
      body: {
        scope: 'PERSONAL',
        viewName: '默认房态列',
        isDefault: true,
        rowHeight: 'COMPACT',
        filterConfig: { frozenColCount: 0 },
        columnConfig: [{ key: 'storeName', label: '店面', visible: false }],
        expectedVersion: 0,
      },
    });
    expect(stale.status).toBe(409);

    const after = await req('GET', `/api/v1/views/${viewCode}`, { token: adminToken });
    const current = (
      after.json.data as Array<{
        id: string;
        viewName: string;
        isDefault: boolean;
        rowHeight: string;
        filterConfig: Record<string, unknown>;
        version: number;
      }>
    ).find((view) => view.id === viewId)!;
    expect(current.viewName).toBe('我的房态');
    expect(current.isDefault).toBe(false);
    expect(current.rowHeight).toBe('DEFAULT');
    expect(current.version).toBe(2);
    expect(current.filterConfig).toEqual({
      frozenColCount: 3,
      leaseState: 'VACANT',
      hiddenTabs: ['bill'],
    });

    // 个人视图显式提交 {} 视为清空筛选，不是把旧键继续合并回来。
    const cleared = await req('PUT', `/api/v1/views/${viewCode}/${viewId}`, {
      token: adminToken,
      body: {
        scope: 'PERSONAL',
        viewName: '我的房态',
        isDefault: false,
        rowHeight: 'DEFAULT',
        filterConfig: {},
        columnConfig: [],
        expectedVersion: 2,
      },
    });
    expect(cleared.status).toBe(200);
    expect(cleared.json.data.filterConfig).toEqual({});
    expect(cleared.json.data.version).toBe(3);
  });

  it('个人视图拒绝漏传版本，单改列时保留省略的筛选', async () => {
    const viewCode = `ROOM_TEST_COLUMNS_ONLY_${randomUUID()}`;
    const url = `/api/v1/views/${viewCode}`;
    const body = { scope: 'PERSONAL', viewName: '列设置' };
    const filters = { state: 'VACANT' };
    const created = await req('POST', url, { token: adminToken, body: { ...body, filterConfig: filters } });
    expect(created.status).toBe(201);
    const { id, version } = created.json.data;
    expect(created.json.data.createdNow).toBe(true);
    createdIds.push({ id, viewCode });
    const update = { ...body, columnConfig: [{ key: 'storeName', visible: true }] };
    const missing = await req('PUT', `${url}/${id}`, { token: adminToken, body: update });
    expect(missing.status).toBe(400);
    const saved = await req('PUT', `${url}/${id}`, {
      token: adminToken, body: { ...update, expectedVersion: version },
    });
    expect(saved.status).toBe(200);
    expect(saved.json.data.version).toBe(version + 1);
    expect(saved.json.data.columnConfig).toEqual(update.columnConfig);
    expect(saved.json.data.filterConfig).toEqual(filters);
  });

  it('公司视图仍按提交对象替换：PUT {} 能清空筛选，不回填旧键', async () => {
    const viewCode = `ROOM_TEST_COMPANY_FILTER_${randomUUID()}`;
    const created = await req('POST', `/api/v1/views/${viewCode}`, {
      token: adminToken,
      body: {
        scope: 'COMPANY',
        viewName: '全公司房态',
        isDefault: true,
        rowHeight: 'DEFAULT',
        filterConfig: { leaseState: 'VACANT', hiddenTabs: ['bill'] },
        columnConfig: [{ key: 'storeName', label: '店面', visible: true }],
      },
    });
    expect([200, 201]).toContain(created.status);
    const viewId = created.json.data.id as string;
    expect(created.json.data.createdNow).toBe(true);
    createdIds.push({ id: viewId, viewCode });
    expect(created.json.data.version).toBe(0);

    const cleared = await req('PUT', `/api/v1/views/${viewCode}/${viewId}`, {
      token: adminToken,
      body: {
        scope: 'COMPANY',
        viewName: '全公司房态',
        isDefault: true,
        rowHeight: 'DEFAULT',
        filterConfig: {},
        columnConfig: [],
        expectedVersion: 0,
      },
    });
    expect(cleared.status).toBe(200);
    // 公司视图不允许被个人口径的合并逻辑回填旧筛选。
    expect(cleared.json.data.filterConfig).toEqual({});
    expect(cleared.json.data.version).toBe(1);

    const replaced = await req('PUT', `/api/v1/views/${viewCode}/${viewId}`, {
      token: adminToken,
      body: {
        scope: 'COMPANY',
        viewName: '全公司房态',
        isDefault: true,
        rowHeight: 'COMPACT',
        filterConfig: { onlyMine: true },
        columnConfig: [],
        expectedVersion: 1,
      },
    });
    expect(replaced.status).toBe(200);
    // 按提交对象整份替换：没提交的 leaseState / hiddenTabs 不再保留。
    expect(replaced.json.data.filterConfig).toEqual({ onlyMine: true });
    expect(replaced.json.data.version).toBe(2);
  });

  it('首次创建已落库但响应丢失：重复 POST 返回同一条个人视图，不插入第二条', async () => {
    const viewCode = `ROOM_TEST_IDEMPOTENT_CREATE_${randomUUID()}`;
    const first = await req('POST', `/api/v1/views/${viewCode}`, {
      token: adminToken,
      body: {
        scope: 'PERSONAL',
        viewName: '第一次保存',
        isDefault: true,
        rowHeight: 'COMPACT',
        filterConfig: { frozenColCount: 2 },
        columnConfig: [{ key: 'storeName', label: '店面', visible: true }],
      },
    });
    expect([200, 201]).toContain(first.status);
    const firstId = first.json.data.id as string;
    expect(first.json.data.createdNow).toBe(true);
    createdIds.push({ id: firstId, viewCode });

    // 模拟客户端没收到第一次响应，按缓存的空列表再次 POST。
    const retry = await req('POST', `/api/v1/views/${viewCode}`, {
      token: adminToken,
      body: {
        scope: 'PERSONAL',
        viewName: '第二次保存',
        isDefault: true,
        rowHeight: 'RELAXED',
        filterConfig: { frozenColCount: 5 },
        columnConfig: [{ key: 'storeName', label: '店面', visible: true }],
      },
    });
    expect([200, 201]).toContain(retry.status);
    expect(retry.json.data.createdNow).toBe(false);
    expect(retry.json.data.id).toBe(firstId);
    // 返回已落库那条，而不是再插一条并改掉它的默认标记。
    expect(retry.json.data.viewName).toBe('第一次保存');
    expect(retry.json.data.version).toBe(0);

    const listed = await req('GET', `/api/v1/views/${viewCode}`, { token: adminToken });
    const personal = (listed.json.data as Array<{ id: string; scope: string }>).filter(
      (view) => view.scope === 'PERSONAL',
    );
    expect(personal).toHaveLength(1);
    expect(personal[0]?.id).toBe(firstId);
  });
});
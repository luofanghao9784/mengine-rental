import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import * as XLSX from 'xlsx';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AUTH_CODES, type CreateIncomePlanRequest, type SwitchWorkContextRequest } from '@mengine/contracts';
import { hashPassword } from '@mengine/domain-rules';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { resolveTenantFromBearer } from '../src/common/resolve-tenant-bearer';
import { IncomePlanService } from '../src/modules/finance/income-plan.service';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const endpoint = '/api/v1/finance/income-plans';
const { companyAlpha, companyBeta, storePudong, storeXuhui } = DEMO_IDS;
const runTag = `测试-勿用 ${randomUUID().slice(0, 8)}`;
const view = AUTH_CODES.FINANCE_BILL_VIEW;
const write = AUTH_CODES.FINANCE_BILL_CREATE;

function planInput(reasonText: string, overrides: Partial<CreateIncomePlanRequest> = {}): CreateIncomePlanRequest {
  return {
    storeId: storePudong, planDirection: 'RECEIVABLE', kindCode: '其他类收入',
    reasonText, relatedPartyType: '其他', relatedPartyName: '测试-勿用 单位',
    totalAmount: '12000.00', periodCount: 12, intervalMonths: 1, payMode: 'EVEN',
    firstDueDate: '2026-01-15', ...overrides,
  };
}

describe('收支计划 与房源无关', () => {
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  let admin: string;
  let beta: string;
  let finance: string;
  let manager: string;
  let agent: string;
  const createdRoleIds: string[] = [];
  const createdUserIds: string[] = [];

  async function req(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, token?: string, body?: unknown) {
    const res = await app.inject({
      method, url,
      headers: {
        ...(token && { authorization: `Bearer ${token}` }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
        'idempotency-key': randomUUID(),
      },
      payload: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.statusCode, json: res.json() };
  }

  async function login(account: string, companyId: string = companyAlpha) {
    const res = await req('POST', '/api/v1/auth/login', undefined, {
      account, companyId, password: process.env.E2E_SEED_PASSWORD,
    });
    expect(res.status).toBe(200);
    return res.json.data.tokens.accessToken as string;
  }

  async function memberForRole(name: string, positionId: string) {
    const password = process.env.E2E_SEED_PASSWORD;
    if (!password) throw new Error('E2E_SEED_PASSWORD is required');
    const username = `${runTag}-${name}`;
    const userId = randomUUID();
    await prisma.withTenant(companyAlpha, async (tx) => {
      await tx.userAccount.create({
        data: {
          id: userId, username, realName: username, passwordHash: hashPassword(password),
          phoneEncrypted: username, phoneHash: userId, phoneMasked: '138****0000',
        },
      });
      await tx.companyMember.create({
        data: {
          companyId: companyAlpha, userId, positionId, storeId: storePudong,
          departmentId: DEMO_IDS.deptAlphaPudong, userNumber: username, displayName: username,
        },
      });
    });
    createdUserIds.push(userId);
    return login(username);
  }

  async function mint(name: string, dataRange: 'STORE' | 'SELF', authCodes: string[], fieldMaskingConfig: Record<string, boolean> = {}) {
    const role = await prisma.withTenant(companyAlpha, async (tx) => {
      const permissions = await tx.platformPermissionCatalog.findMany({ where: { authCode: { in: authCodes } } });
      expect(permissions.map((p) => p.authCode).sort()).toEqual([...authCodes].sort());
      return tx.positionRole.create({
        data: {
          companyId: companyAlpha, roleCode: `${runTag}-${name}`, roleName: `${runTag} ${name}`,
          dataRange, fieldMaskingConfig,
          permissions: { create: permissions.map((p) => ({ companyId: companyAlpha, authCode: p.authCode, permissionId: p.id })) },
        },
      });
    });
    createdRoleIds.push(role.id);
    return memberForRole(name, role.id);
  }

  async function switchScope(token: string, selection: SwitchWorkContextRequest) {
    expect((await req('PUT', '/api/v1/auth/work-context', token, selection)).status).toBe(200);
  }

  async function create(token: string, reason: string, overrides: Partial<CreateIncomePlanRequest> = {}) {
    const res = await req('POST', endpoint, token, planInput(reason, overrides));
    expect(res.status).toBe(201);
    return res.json.data;
  }

  async function list(token: string, keyword: string) {
    const res = await req('GET', `${endpoint}?${new URLSearchParams({ keyword })}`, token);
    expect(res.status).toBe(200);
    return res.json.data as {
      items: { id: string; reasonText: string; totalAmount: string; completedAmount: string }[];
      summary: { totalAmount: string; completedAmount: string };
    };
  }

  async function exported(token: string, keyword: string) {
    const res = await app.inject({
      method: 'GET', url: `${endpoint}/export?${new URLSearchParams({ keyword })}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    const workbook = XLSX.read(res.rawPayload, { type: 'buffer' });
    return XLSX.utils.sheet_to_json<{ 款项原因: string; 计划总金额: string; 已完成金额: string }>(
      workbook.Sheets['与房源无关收支计划'],
    );
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter({ logger: false }), {
      logger: false,
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(TenantPrismaService);
    admin = await login('admin@demo.local');
    beta = await login('admin@demo.local', companyBeta);
    manager = await login('manager@demo.local');
    agent = await login('agent@demo.local');
    finance = await memberForRole('公司财务', DEMO_IDS.posAlphaFinance);
    await switchScope(admin, { mode: 'COMPANY' });
    await switchScope(finance, { mode: 'COMPANY' });
  });

  afterAll(async () => {
    try {
      await prisma.withTenant(companyAlpha, async (tx) => {
        await tx.incomeExpenditurePlan.deleteMany({ where: { reasonText: { startsWith: runTag } } });
        await tx.companyMember.deleteMany({ where: { userId: { in: createdUserIds } } });
        await tx.userAccount.deleteMany({ where: { id: { in: createdUserIds } } });
        await tx.positionRole.deleteMany({ where: { id: { in: createdRoleIds } } });
      });
    } finally {
      await app.close();
    }
  });

  it('blast-radius：GET /finance/plan 聚合语义不变', async () => {
    const url = '/api/v1/finance/plan?hasHousing=true';
    const before = await req('GET', url, admin);
    expect(before.status).toBe(200);
    expect(Array.isArray(before.json.data)).toBe(true);
    expect(before.json.data).not.toHaveLength(0);
    for (const row of before.json.data) {
      expect(typeof row.month).toBe('string');
      expect(typeof row.receivableTotal).toBe('string');
      expect(typeof row.payableTotal).toBe('string');
      expect(typeof row.netPlanned).toBe('string');
      expect(typeof row.billCount).toBe('number');
    }
    await create(admin, `${runTag} 旧聚合`);
    const after = await req('GET', url, admin);
    expect(after.status).toBe(200);
    expect(after.json.data).toEqual(before.json.data);
  });

  it('创建计划和读取期次只使用一个租户事务', async () => {
    const tenant = await resolveTenantFromBearer(prisma, `Bearer ${admin}`, randomUUID());
    if (!tenant) throw new Error('管理员租户上下文不存在');
    const transactions = vi.spyOn(prisma, 'withTenant');
    try {
      const plan = await app.get(IncomePlanService).createPlan(tenant, planInput(`${runTag} 事务`));
      expect(transactions).toHaveBeenCalledTimes(1);
      expect(plan.periods).toHaveLength(12);
    } finally {
      transactions.mockRestore();
    }
  });

  it('清单1 R1 全公司添加、导出、删除；全房通核对 RC-1 创建立即返回十二期详情', async () => {
    const tag = `${runTag} 清单1号`;
    const plan = await create(admin, tag);
    expect(plan.totalAmount).toBe('12000.00');
    expect(plan.periodCount).toBe(12);
    expect(plan.periods).toHaveLength(12);
    expect(plan.periods).toEqual(Array.from({ length: 12 }, (_, i) => ({
      seq: i + 1, dueDate: `2026-${String(i + 1).padStart(2, '0')}-15`,
      amount: '1000.00', completedAmount: '0.00', status: 'PENDING',
    })));
    const detail = await req('GET', `${endpoint}/${plan.id}`, admin);
    expect(detail.status).toBe(200);
    expect(detail.json.data).toEqual(plan);
    expect((await list(admin, tag)).items.map((p) => p.id)).toEqual([plan.id]);
    expect(await exported(admin, tag)).toMatchObject([{ 款项原因: tag, 计划总金额: '12000.00' }]);
    expect((await req('DELETE', `${endpoint}/${plan.id}`, admin)).status).toBe(200);
    expect((await list(admin, tag)).items).toEqual([]);
    expect((await req('GET', `${endpoint}/${plan.id}`, admin)).status).toBe(404);
  });

  it('清单2 R2 公司财务可跨店添加并查看全公司计划', async () => {
    const tag = `${runTag} 财务`;
    const a = await create(admin, tag);
    const b = await create(finance, tag, { storeId: storeXuhui });
    const rows = (await list(finance, tag)).items;
    expect(rows.map((p) => p.id).sort()).toEqual([a.id, b.id].sort());
    for (const row of rows) {
      expect(row.totalAmount).toBe('12000.00');
      expect(Object.keys(row).sort()).toEqual([
        'id', 'storeId', 'storeName', 'planDirection', 'planTypeLabel', 'kindCode', 'reasonText',
        'relatedPartyLabel', 'periodCount', 'intervalLabel', 'totalAmount', 'completedAmount',
        'registrarName', 'auditStatus', 'auditLabel', 'remark', 'priceProtectedKind', 'canDelete',
      ].sort());
    }
  });

  it('清单3 R3 店长仅能在本店添加并查看，他店添加 403', async () => {
    const tag = `${runTag} 店长`;
    await create(admin, tag);
    const own = await create(manager, tag, { storeId: storeXuhui });
    expect((await list(manager, tag)).items.map((p) => p.id)).toEqual([own.id]);
    expect((await req('POST', endpoint, manager, planInput(tag))).status).toBe(403);
  });

  it('清单4 R4 SELF 仅能看到自己录入的计划', async () => {
    const token = await mint('本人', 'SELF', [view, write]);
    const tag = `${runTag} 同店录入`;
    const own = await create(token, tag);
    const other = await create(admin, tag);
    expect((await list(token, tag)).items.map((p) => p.id)).toEqual([own.id]);
    expect((await req('GET', `${endpoint}/${other.id}`, token)).status).toBe(404);
  });

  it('清单5 R6 受保护种类、期次、汇总及 Excel 遮蔽；RC-6、RC-7', async () => {
    const token = await mint('无金额', 'STORE', [view]);
    const mixed = await mint('仅普通金额', 'STORE', [view], { viewPayInfo: true });
    const tag = `${runTag} 金额`;
    const protectedPlan = await create(admin, tag + '甲', { kindCode: '房租或押金类收入' });
    await create(admin, tag + '乙', { totalAmount: '10000.00', periodCount: 4 });
    await create(admin, tag + '丙', { totalAmount: '6000.00', periodCount: 3 });
    const mask = '***';
    for (const [actor, totals, completed, summary] of [
      [admin, ['12000.00', '10000.00', '6000.00'], ['0.00', '0.00', '0.00'], ['28000.00', '0.00']],
      [token, [mask, mask, mask], [mask, mask, mask], [mask, mask]],
      [mixed, [mask, '10000.00', '6000.00'], [mask, '0.00', '0.00'], [mask, mask]],
    ] as const) {
      const result = await list(actor, tag);
      expect(result.summary).toEqual({ totalAmount: summary[0], completedAmount: summary[1] });
      const excel = await exported(actor, tag);
      expect(result.items).toHaveLength(3);
      expect(excel).toHaveLength(3);
      for (const [i, suffix] of ['甲', '乙', '丙'].entries()) {
        const reason = tag + suffix;
        expect(result.items.find((p) => p.reasonText === reason)).toMatchObject({
          totalAmount: totals[i], completedAmount: completed[i],
        });
        expect(excel.find((p) => p.款项原因 === reason)).toMatchObject({
          计划总金额: totals[i], 已完成金额: completed[i],
        });
      }
    }
    const detail = await req('GET', `${endpoint}/${protectedPlan.id}`, token);
    expect(detail.status).toBe(200);
    expect(detail.json.data.periods.map((p: { amount: string; completedAmount: string }) => [p.amount, p.completedAmount]))
      .toEqual(Array(12).fill([mask, mask]));
  });

  it('清单6 R7 无查看权限 403', async () => {
    const token = await mint('无权限', 'STORE', []);
    expect((await req('GET', endpoint, token)).status).toBe(403);
    expect((await req('GET', endpoint + '/export', token)).status).toBe(403);
    expect((await req('POST', endpoint, token, planInput(`${runTag} 拒绝`))).status).toBe(403);
  });

  it('清单7 仅有查看权限可以看，添加及删除均为 403', async () => {
    const tag = `${runTag} 仅查看`;
    const plan = await create(admin, tag);
    expect((await list(agent, tag)).items.map((p) => p.id)).toEqual([plan.id]);
    expect((await req('POST', endpoint, agent, planInput(tag))).status).toBe(403);
    expect((await req('DELETE', `${endpoint}/${plan.id}`, agent)).status).toBe(403);
  });

  it.each(['清单8 R8 他店', '清单9 R9 他公司管理员'])('%s 列表不出现，详情与删除均为 404', async (role) => {
    const token = role.startsWith('清单8') ? manager : beta;
    const tag = `${runTag} ${role}`;
    const plan = await create(admin, tag);
    expect((await list(token, tag)).items).toEqual([]);
    if (token === beta) expect((await list(beta, '')).items).toEqual([]);
    expect(await exported(token, tag)).toEqual([]);
    expect((await req('GET', `${endpoint}/${plan.id}`, token)).status).toBe(404);
    expect((await req('DELETE', `${endpoint}/${plan.id}`, token)).status).toBe(404);
    expect((await req('GET', `${endpoint}/${plan.id}`, admin)).status).toBe(200);
  });

  it.each(['R1', 'R2'])('清单10 %s 切换工作范围，列表、汇总和导出同步变化', async (role) => {
    const token = role === 'R1' ? admin : finance;
    const tag = `${runTag} 范围${role}`;
    const a = await create(admin, tag + '浦东');
    const b = await create(admin, tag + '徐汇', { storeId: storeXuhui, totalAmount: '6000.00' });
    try {
      await switchScope(token, { mode: 'STORE', storeId: storeXuhui });
      const single = await list(token, tag);
      expect(single.items.map((p) => p.id)).toEqual([b.id]);
      expect(single.summary.totalAmount).toBe('6000.00');
      expect((await exported(token, tag)).map((p) => p.款项原因)).toEqual([tag + '徐汇']);

      await switchScope(token, { mode: 'COMPANY' });
      const all = await list(token, tag);
      expect(all.items.map((p) => p.id).sort()).toEqual([a.id, b.id].sort());
      expect(all.summary.totalAmount).toBe('18000.00');
      expect((await exported(token, tag)).map((p) => p.款项原因).sort()).toEqual([tag + '浦东', tag + '徐汇'].sort());
    } finally {
      await switchScope(token, { mode: 'COMPANY' });
    }
  });

  it('清单11 掩码金额写入返回 400', async () => {
    const tag = `${runTag} 拒绝掩码`;
    const res = await req('POST', endpoint, admin, planInput(tag, { totalAmount: '***' }));
    expect(res.status).toBe(400);
    expect(res.json.error.message).toBe('totalAmount: 金额格式不正确，请输入有效数字（最多保留两位小数，如 1888 或 1888.00）');
    expect((await list(admin, tag)).items).toEqual([]);
  });
});

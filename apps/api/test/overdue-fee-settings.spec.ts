import 'reflect-metadata';
import path from 'node:path';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Prisma } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const SEED_PASSWORD = process.env.E2E_SEED_PASSWORD;
if (!SEED_PASSWORD) throw new Error('E2E_SEED_PASSWORD must be set for overdue-fee-settings.spec.ts');

const VALIDATION_TEXT = '请勾选产生逾期费的费用类型(房租/其他费/挂账)';
const RULE_DOMAIN = 'RENTAL_DEFAULT' as const;
const RULE_KEY = 'qft_lease_preferences';

type ApiResult = { status: number; json: { data?: Record<string, unknown>; error?: { message?: string } } };

describe('第 7 批 7.2：逾期费设置默认值、保存校验与落库（D24）', () => {
  let app: NestFastifyApplication;
  let tenantPrisma: TenantPrismaService;
  let adminToken = '';
  let agentToken = '';
  let originalPayload: Record<string, unknown> | null = null;

  async function req(
    method: 'GET' | 'PUT',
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

  async function putOverdueFee(overdueFee: Record<string, unknown>, token = adminToken) {
    return req('PUT', `/api/v1/rules/COMPANY/${DEMO_IDS.companyAlpha}`, {
      token,
      body: {
        ruleDomain: RULE_DOMAIN,
        businessType: null,
        ruleKey: RULE_KEY,
        rulePayload: { overdueFee },
      },
    });
  }

  async function putStoreOverdueFee(storeId: string, overdueFee: Record<string, unknown>, token: string) {
    return req('PUT', `/api/v1/rules/STORE/${storeId}`, {
      token,
      body: {
        ruleDomain: RULE_DOMAIN,
        businessType: null,
        ruleKey: RULE_KEY,
        rulePayload: { overdueFee },
      },
    });
  }

  async function readCompanyRule() {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.businessRuleConfig.findUnique({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: DEMO_IDS.companyAlpha,
            scopeType: 'COMPANY',
            scopeId: DEMO_IDS.companyAlpha,
            ruleDomain: RULE_DOMAIN,
            ruleKey: RULE_KEY,
          },
        },
      }),
    );
  }

  async function restoreOriginalRule() {
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const where = {
        companyId_scopeType_scopeId_ruleDomain_ruleKey: {
          companyId: DEMO_IDS.companyAlpha,
          scopeType: 'COMPANY',
          scopeId: DEMO_IDS.companyAlpha,
          ruleDomain: RULE_DOMAIN,
          ruleKey: RULE_KEY,
        },
      } as const;
      if (originalPayload) {
        await tx.businessRuleConfig.upsert({
          where,
          create: {
            companyId: DEMO_IDS.companyAlpha,
            scopeType: 'COMPANY',
            scopeId: DEMO_IDS.companyAlpha,
            ruleDomain: RULE_DOMAIN,
            ruleKey: RULE_KEY,
            rulePayload: originalPayload as Prisma.InputJsonValue,
          },
          update: { rulePayload: originalPayload as Prisma.InputJsonValue },
        });
      } else {
        await tx.businessRuleConfig.deleteMany({
          where: {
            companyId: DEMO_IDS.companyAlpha,
            scopeType: 'COMPANY',
            scopeId: DEMO_IDS.companyAlpha,
            ruleDomain: RULE_DOMAIN,
            ruleKey: RULE_KEY,
          },
        });
      }
    });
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

    const existing = await readCompanyRule();
    originalPayload = existing ? ((existing.rulePayload || {}) as Record<string, unknown>) : null;

    const adminAuth = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        account: 'admin@demo.local',
        password: SEED_PASSWORD,
        companyId: DEMO_IDS.companyAlpha,
      }),
    });
    expect(adminAuth.statusCode, adminAuth.body).toBe(200);
    adminToken = JSON.parse(adminAuth.body).data.tokens.accessToken;
    const setCtx = await req('PUT', '/api/v1/auth/work-context', {
      token: adminToken,
      body: { mode: 'COMPANY' },
    });
    expect(setCtx.status).toBe(200);

    const agentAuth = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ account: 'agent@demo.local', password: SEED_PASSWORD }),
    });
    expect(agentAuth.statusCode, agentAuth.body).toBe(200);
    agentToken = JSON.parse(agentAuth.body).data.tokens.accessToken;
  });

  afterEach(async () => {
    await restoreOriginalRule();
  });

  afterAll(async () => {
    if (tenantPrisma) await restoreOriginalRule();
    await app?.close();
  });

  it('开启但未勾费用类型时按原文拦截，且不把开关写成已开启', async () => {
    const baseline = await putOverdueFee({ enabled: false, mode: 'UNIFIED', feeTypes: [] });
    expect(baseline.status, JSON.stringify(baseline.json)).toBe(200);

    const res = await putOverdueFee({ enabled: true, mode: 'UNIFIED', feeTypes: [] });
    expect(res.status, JSON.stringify(res.json)).toBe(400);
    expect(res.json.error?.message).toBe(VALIDATION_TEXT);

    const stored = await readCompanyRule();
    const storedOverdue = (stored?.rulePayload as Record<string, unknown> | undefined)?.overdueFee as
      | Record<string, unknown>
      | undefined;
    expect(storedOverdue?.enabled).toBe(false);

    const effective = await req('GET', '/api/v1/rules/effective?ruleDomain=RENTAL_DEFAULT', {
      token: adminToken,
    });
    expect(effective.status).toBe(200);
    const rows = (effective.json.data as unknown as Array<{ ruleKey: string; effectiveValue: Record<string, unknown> }>) ?? [];
    const found = rows.find((row) => row.ruleKey === RULE_KEY);
    const effectiveOverdue = found?.effectiveValue?.overdueFee as Record<string, unknown> | undefined;
    expect(effectiveOverdue?.enabled).toBe(false);
  });

  it('勾选费用类型后可保存，默认值与各块字段按原文落库', async () => {
    const res = await putOverdueFee({
      enabled: true,
      mode: 'UNIFIED',
      feeTypes: ['RENT', 'OTHER_FEE'],
      unified: { startFrom: 'RECEIVABLE_TIME', days: 7, basis: 'OUTSTANDING', rates: { outstanding: '0.5' } },
    });
    expect(res.status, JSON.stringify(res.json)).toBe(200);

    const stored = await readCompanyRule();
    const payload = stored?.rulePayload as Record<string, unknown>;
    const overdue = payload.overdueFee as Record<string, unknown>;
    expect(overdue.enabled).toBe(true);
    expect(overdue.mode).toBe('UNIFIED');
    expect(overdue.feeTypes).toEqual(['RENT', 'OTHER_FEE']);
    // 未提交的字段按采集默认值补齐：已收部分勾选、账期、统一设置、原有账单按新规则（是）。
    expect(overdue.receivedPart).toBe(true);
    expect(overdue.receivedPartPeriod).toBe('ACCOUNT_PERIOD');
    expect(overdue.recalcExisting).toBe('YES');
    expect(overdue.accountPeriod).toBe('LATEST_UNPAID');
    expect(overdue.depositScope).toBe('EXCLUDE_DEPOSIT');
    expect(overdue.unified).toEqual({
      startFrom: 'RECEIVABLE_TIME',
      days: '7',
      basis: 'OUTSTANDING',
      rates: { outstanding: '0.5', receivable: '', monthlyRent: '' },
    });
    expect(overdue.separate).toEqual({
      rent: { startFrom: '', days: '', basis: '', rates: { outstanding: '', receivable: '', monthlyRent: '' } },
      otherFee: { startFrom: '', days: '', basis: '', rates: { outstanding: '', receivable: '', monthlyRent: '' } },
      onAccount: { startFrom: '', days: '', basis: '', rates: { outstanding: '', receivable: '', monthlyRent: '' } },
    });

    const effective = await req('GET', '/api/v1/rules/effective?ruleDomain=RENTAL_DEFAULT', {
      token: adminToken,
    });
    expect(effective.status).toBe(200);
    const rows = effective.json.data as unknown as Array<{ ruleKey: string; effectiveValue: Record<string, unknown> }>;
    const found = rows.find((row) => row.ruleKey === RULE_KEY);
    const effectiveOverdue = found?.effectiveValue?.overdueFee as Record<string, unknown>;
    expect(effectiveOverdue.enabled).toBe(true);
    expect(effectiveOverdue.feeTypes).toEqual(['RENT', 'OTHER_FEE']);
  });

  it('单独设置下房租块保留「按当月租金」，其他费与挂账不落该口径', async () => {
    const res = await putOverdueFee({
      enabled: true,
      mode: 'SEPARATE',
      feeTypes: [],
      separate: {
        rent: { startFrom: 'VALIDITY_START', days: 3, basis: 'MONTHLY_RENT', rates: { monthlyRent: '0.3' } },
        otherFee: { startFrom: 'RECEIVABLE_TIME', days: 5, basis: 'OUTSTANDING', rates: { outstanding: '0.2' } },
        onAccount: { startFrom: 'RECEIVABLE_TIME', days: 10, basis: 'RECEIVABLE', rates: { receivable: '0.1' } },
      },
    });
    expect(res.status, JSON.stringify(res.json)).toBe(200);

    const stored = await readCompanyRule();
    const overdue = (stored?.rulePayload as Record<string, unknown>).overdueFee as Record<string, unknown>;
    const separate = overdue.separate as Record<string, Record<string, unknown>>;
    expect(overdue.mode).toBe('SEPARATE');
    expect(separate.rent.basis).toBe('MONTHLY_RENT');
    expect((separate.rent.rates as Record<string, unknown>).monthlyRent).toBe('0.3');
    expect(separate.otherFee.basis).toBe('OUTSTANDING');
    expect(separate.onAccount.basis).toBe('RECEIVABLE');
  });

  it('非企业级管理员不能修改公司级规则（沿用现有规则权限）', async () => {
    const res = await putOverdueFee(
      { enabled: true, mode: 'UNIFIED', feeTypes: ['RENT'] },
      agentToken,
    );
    expect(res.status).toBe(403);
  });

  it('无门店级规则权限的人提交非法逾期费时先返回 403 而不是 400', async () => {
    const res = await putStoreOverdueFee(
      DEMO_IDS.storePudong,
      { enabled: true, mode: 'UNIFIED', feeTypes: [] },
      agentToken,
    );
    expect(res.status, JSON.stringify(res.json)).toBe(403);
  });
});

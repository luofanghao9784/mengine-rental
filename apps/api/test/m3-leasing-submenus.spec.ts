import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { EXT_IDS } from '@mengine/database/scripts/seed-qft-extensions';
import { decryptPii, hmacBlindIndex } from '@mengine/domain-rules';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { invalidPhoneWritebacks, unsupportedPhoneUpdates } from './phone-writeback-cases';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

describe('M3 Leasing Submenus Backend Parity (F10 + F11 + FORCE RLS + RBAC + PII)', () => {
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;

  let adminAlphaToken = '';
  let adminBetaToken = '';
  let agentAlphaToken = '';

  const cleanupIds = {
    decorateReports: [] as string[],
    suppliers: [] as string[],
    assets: [] as string[],
    goodsWorkOrders: [] as string[],
    patrolRules: [] as string[],
    patrolTasks: [] as string[],
    workOrders: [] as string[],
    shiftPlans: [] as string[],
    iotDevices: [] as string[],
    verifyRecords: [] as string[],
    hotelOrders: [] as string[],
    financeBills: [] as string[],
    housings: [] as string[],
    rooms: [] as string[],
    contracts: [] as string[],
    utilityRules: [] as Array<{ scopeType: string; scopeId: string; utilityType: string }>,
  };

  async function req(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    opts?: { token?: string; body?: unknown; headers?: Record<string, string> },
  ) {
    const res = await app.inject({
      method,
      url,
      headers: {
        ...(opts?.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts?.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(opts?.headers || {}),
      },
      payload: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const text = res.body;
    const json = text ? JSON.parse(text) : null;
    return { status: res.statusCode, json, headers: res.headers };
  }

  async function reqBinary(url: string, token: string) {
    const res = await app.inject({
      method: 'GET',
      url,
      headers: { authorization: `Bearer ${token}` },
    });
    return { status: res.statusCode, headers: res.headers, buffer: res.rawPayload };
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(
      AppModule,
      new FastifyAdapter({ logger: false, bodyLimit: 20 * 1024 * 1024, maxParamLength: 2048 }),
      { logger: false },
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(TenantPrismaService);

    // Login adminAlpha (default Alpha)
    const loginAlpha = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    expect(loginAlpha.status).toBe(200);
    adminAlphaToken = loginAlpha.json.data.tokens.accessToken;
    const companyScope = await req('PUT', '/api/v1/auth/work-context', {
      token: adminAlphaToken, body: { mode: 'COMPANY' },
    });
    expect(companyScope.status).toBe(200);

    // Separate session for adminBeta so adminAlphaToken stays valid
    const loginBetaInit = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: 'DemoPass123!', companyId: DEMO_IDS.companyBeta },
    });
    expect(loginBetaInit.status).toBe(200);
    adminBetaToken = loginBetaInit.json.data.tokens.accessToken;

    // Login agentAlpha (restricted permissions)
    const loginAgent = await req('POST', '/api/v1/auth/login', {
      body: { account: 'agent@demo.local', password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    expect(loginAgent.status).toBe(200);
    agentAlphaToken = loginAgent.json.data.tokens.accessToken;
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        if (cleanupIds.goodsWorkOrders.length > 0) {
          await tx.goodsWorkOrder.deleteMany({ where: { id: { in: cleanupIds.goodsWorkOrders } } });
        }
        if (cleanupIds.assets.length > 0) {
          await tx.propertyAsset.deleteMany({ where: { id: { in: cleanupIds.assets } } });
        }
        if (cleanupIds.decorateReports.length > 0) {
          await tx.decorateReport.deleteMany({ where: { id: { in: cleanupIds.decorateReports } } });
        }
        if (cleanupIds.suppliers.length > 0) {
          await tx.supplierWorker.deleteMany({ where: { supplierId: { in: cleanupIds.suppliers } } });
          await tx.supplier.deleteMany({ where: { id: { in: cleanupIds.suppliers } } });
        }
        if (cleanupIds.patrolTasks.length > 0) {
          await tx.patrolTask.deleteMany({ where: { id: { in: cleanupIds.patrolTasks } } });
        }
        if (cleanupIds.patrolRules.length > 0) {
          await tx.patrolRule.deleteMany({ where: { id: { in: cleanupIds.patrolRules } } });
        }
        if (cleanupIds.workOrders.length > 0) {
          await tx.repairWorkOrder.deleteMany({ where: { id: { in: cleanupIds.workOrders } } });
        }
        if (cleanupIds.iotDevices.length > 0) {
          await tx.iotMeterRecord.deleteMany({ where: { deviceId: { in: cleanupIds.iotDevices } } });
          await tx.lockPasswordAuth.deleteMany({ where: { deviceId: { in: cleanupIds.iotDevices } } });
          await tx.smartDevice.deleteMany({ where: { id: { in: cleanupIds.iotDevices } } });
        }
        for (const r of cleanupIds.utilityRules) {
          await tx.utilityRuleConfig.deleteMany({
            where: { scopeType: r.scopeType as 'ROOM', scopeId: r.scopeId, utilityType: r.utilityType as 'ELECTRICITY_METER' },
          });
        }
        if (cleanupIds.verifyRecords.length > 0) {
          await tx.propertyVerifyRecord.deleteMany({ where: { id: { in: cleanupIds.verifyRecords } } });
        }
        if (cleanupIds.hotelOrders.length > 0) {
          await tx.hotelShortOrder.deleteMany({ where: { id: { in: cleanupIds.hotelOrders } } });
        }
        if (cleanupIds.financeBills.length > 0) {
          await tx.financeBillItem.deleteMany({ where: { billId: { in: cleanupIds.financeBills } } });
          await tx.financeBill.deleteMany({ where: { id: { in: cleanupIds.financeBills } } });
        }
        if (cleanupIds.contracts.length > 0) {
          await tx.contractRentStage.deleteMany({ where: { contractId: { in: cleanupIds.contracts } } });
          await tx.contractTreaty.deleteMany({ where: { id: { in: cleanupIds.contracts } } });
        }
        if (cleanupIds.rooms.length > 0) {
          await tx.room.deleteMany({ where: { id: { in: cleanupIds.rooms } } });
        }
        if (cleanupIds.housings.length > 0) {
          await tx.housing.deleteMany({ where: { id: { in: cleanupIds.housings } } });
        }
      });

      for (const planId of cleanupIds.shiftPlans) {
        await req('DELETE', `/api/v1/work-orders/shift-plans/${planId}`, { token: adminAlphaToken }).catch(() => undefined);
      }
    }
    await app.close();
  });

  // ==========================================================================
  // F11.1 装修报表 (/api/v1/decorate-reports)
  // ==========================================================================
  describe('F11.1 装修报表 (/api/v1/decorate-reports)', () => {
    it('supports CRUD, list array envelope, full QFT audit state machine, ledger posting lock, summary, excel export, RLS & RBAC', async () => {
      const tag = randomUUID().slice(0, 6).toUpperCase();

      // Create
      const createRes = await req('POST', '/api/v1/decorate-reports', {
        token: adminAlphaToken,
        body: {
          storeId: DEMO_IDS.storeXuhui,
          housingId: DEMO_IDS.housingAlphaFocus,
          roomId: DEMO_IDS.roomAlphaFocus1,
          businessType: 'CENTRALIZED',
          roomAddress: `集中公寓装修测试_${tag}`,
          decorateStatus: 'DECORATED',
          foremanName: '张工长',
          startDate: '2026-11-01',
          endDate: '2026-11-15',
          decorateTotalAmount: '6800.00',
          planCount: 2,
          planItems: [
            { itemName: '墙面乳胶漆', amount: '3800.00' },
            { itemName: '实木地板', amount: '3000.00' },
          ],
          remark: 'M3 装修测试',
        },
      });
      expect(createRes.status).toBe(201);
      const deco = createRes.json.data;
      cleanupIds.decorateReports.push(deco.id);
      expect(deco.auditStatus).toBe('PENDING_SUBMIT');
      expect(deco.ledgerStatus).toBe('PENDING_LEDGER');
      expect(deco.decorateTotalAmount).toBe('6800.00');

      // List returns paginated Array in data (T3-08 requirement)
      const listRes = await req('GET', `/api/v1/decorate-reports?roomId=${DEMO_IDS.roomAlphaFocus1}&pageSize=50`, {
        token: adminAlphaToken,
      });
      expect(listRes.status).toBe(200);
      expect(Array.isArray(listRes.json.data)).toBe(true);
      expect(listRes.json.meta.pagination).toBeDefined();
      expect(listRes.json.data.some((d: { id: string }) => d.id === deco.id)).toBe(true);

      // Summary & Export
      const summaryRes = await req('GET', '/api/v1/decorate-reports/summary', { token: adminAlphaToken });
      expect(summaryRes.status).toBe(200);
      expect(summaryRes.json.data.total).toBeGreaterThanOrEqual(1);

      const exportRes = await reqBinary('/api/v1/decorate-reports/export', adminAlphaToken);
      expect(exportRes.status).toBe(200);
      const wb = XLSX.read(exportRes.buffer, { type: 'buffer' });
      expect(wb.SheetNames.length).toBeGreaterThanOrEqual(1);

      // Detail + Cross-tenant RLS 404
      const detailRes = await req('GET', `/api/v1/decorate-reports/${deco.id}`, { token: adminAlphaToken });
      expect(detailRes.status).toBe(200);
      const crossGet = await req('GET', `/api/v1/decorate-reports/${deco.id}`, { token: adminBetaToken });
      expect(crossGet.status).toBe(404);

      // RBAC 403 for agentAlpha
      const agentAudit = await req('POST', `/api/v1/decorate-reports/${deco.id}/audit`, {
        token: agentAlphaToken,
        body: { stage: 'SUBMIT', decision: 'APPROVE' },
      });
      expect(agentAudit.status).toBe(403);

      // Invalid state jump from PENDING_SUBMIT -> RECHECK (409)
      const skipAudit = await req('POST', `/api/v1/decorate-reports/${deco.id}/audit`, {
        token: adminAlphaToken,
        body: { stage: 'RECHECK', decision: 'APPROVE' },
      });
      expect(skipAudit.status).toBe(409);

      // Patch before ledger post
      const patchRes = await req('PATCH', `/api/v1/decorate-reports/${deco.id}`, {
        token: adminAlphaToken,
        body: { foremanName: '张工长(核验)' },
      });
      expect(patchRes.status).toBe(200);
      expect(patchRes.json.data.foremanName).toBe('张工长(核验)');

      // Full QFT State Machine: SUBMIT -> AUDIT(REJECT) -> SUBMIT -> AUDIT(APPROVE) -> RECHECK(APPROVE) -> LEDGER_POST
      const s1 = await req('POST', `/api/v1/decorate-reports/${deco.id}/audit`, {
        token: adminAlphaToken,
        body: { stage: 'SUBMIT', decision: 'APPROVE' },
      });
      expect(s1.status).toBe(200);
      expect(s1.json.data.auditStatus).toBe('PENDING_AUDIT');

      const s2Reject = await req('POST', `/api/v1/decorate-reports/${deco.id}/audit`, {
        token: adminAlphaToken,
        body: { stage: 'AUDIT', decision: 'REJECT', comment: '报价单需补充明细' },
      });
      expect(s2Reject.status).toBe(200);
      expect(s2Reject.json.data.auditStatus).toBe('AUDIT_REJECTED');

      // Re-submit after reject
      const s3 = await req('POST', `/api/v1/decorate-reports/${deco.id}/audit`, {
        token: adminAlphaToken,
        body: { stage: 'SUBMIT', decision: 'APPROVE' },
      });
      expect(s3.status).toBe(200);
      expect(s3.json.data.auditStatus).toBe('PENDING_AUDIT');

      const s4 = await req('POST', `/api/v1/decorate-reports/${deco.id}/audit`, {
        token: adminAlphaToken,
        body: { stage: 'AUDIT', decision: 'APPROVE' },
      });
      expect(s4.status).toBe(200);
      expect(s4.json.data.auditStatus).toBe('PENDING_RECHECK');

      const s5 = await req('POST', `/api/v1/decorate-reports/${deco.id}/audit`, {
        token: adminAlphaToken,
        body: { stage: 'RECHECK', decision: 'APPROVE' },
      });
      expect(s5.status).toBe(200);
      expect(s5.json.data.auditStatus).toBe('APPROVED');

      const s6 = await req('POST', `/api/v1/decorate-reports/${deco.id}/audit`, {
        token: adminAlphaToken,
        body: { stage: 'LEDGER_POST', decision: 'APPROVE' },
      });
      expect(s6.status).toBe(200);
      expect(s6.json.data.ledgerStatus).toBe('POSTED');

      // Posted report blocks PATCH and DELETE (409)
      const patchPosted = await req('PATCH', `/api/v1/decorate-reports/${deco.id}`, {
        token: adminAlphaToken,
        body: { foremanName: '禁止修改' },
      });
      expect(patchPosted.status).toBe(409);
      const delPosted = await req('DELETE', `/api/v1/decorate-reports/${deco.id}`, { token: adminAlphaToken });
      expect(delPosted.status).toBe(409);

      // Verify soft delete works on non-posted report
      const tempDeco = await req('POST', '/api/v1/decorate-reports', {
        token: adminAlphaToken,
        body: { roomAddress: `待删除装修_${tag}` },
      });
      expect(tempDeco.status).toBe(201);
      cleanupIds.decorateReports.push(tempDeco.json.data.id);
      const delOk = await req('DELETE', `/api/v1/decorate-reports/${tempDeco.json.data.id}`, {
        token: adminAlphaToken,
      });
      expect(delOk.status).toBe(200);
    });
  });

  // ==========================================================================
  // F11.2 供应商 & 工人 (/api/v1/suppliers)
  // ==========================================================================
  describe('F11.2 供应商与工人 (/api/v1/suppliers)', () => {
    it('联系人和工人更新拒绝电话掩码、纯空白和会留在库内的不可见字符', async () => {
      const contactPhone = '13812340000';
      const workerPhone = '13856780000';
      const supplier = await req('POST', '/api/v1/suppliers', {
        token: adminAlphaToken,
        body: { supplierName: '测试-勿用 掩码写回', contactName: '周经理', contactPhone },
      });
      expect(supplier.status).toBe(201);
      const supplierId = supplier.json.data.id as string;
      cleanupIds.suppliers.push(supplierId);
      const supplierUrl = `/api/v1/suppliers/${supplierId}`;
      const worker = await req('POST', `${supplierUrl}/workers`, {
        token: adminAlphaToken,
        body: { supplierId, workerName: '张电工', workerPhone },
      });
      expect(worker.status).toBe(201);
      const workerId = worker.json.data.id as string;
      const readPhones = () => prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.supplier.findUniqueOrThrow({
          where: { id: supplierId },
          select: {
            contactPhoneEncrypted: true, contactPhoneHash: true, contactPhoneMasked: true,
            workers: { where: { id: workerId }, select: { phoneEncrypted: true, phoneHash: true, phoneMasked: true } },
          },
        }),
      );
      const before = await readPhones();
      expect(decryptPii(before.contactPhoneEncrypted!)).toBe(contactPhone);
      expect(before.contactPhoneHash).toBe(hmacBlindIndex(contactPhone));
      expect(decryptPii(before.workers[0].phoneEncrypted)).toBe(workerPhone);
      expect(before.workers[0].phoneHash).toBe(hmacBlindIndex(workerPhone));

      const invalidPhones = [
        ...invalidPhoneWritebacks('138****0000'),
        ...unsupportedPhoneUpdates(contactPhone),
        `${contactPhone}\u2060`,
      ];
      for (const method of ['PATCH', 'PUT'] as const) {
        for (const phone of invalidPhones) {
          const contactUpdate = await req(method, supplierUrl, {
            token: adminAlphaToken, body: { contactPhone: phone },
          });
          expect(contactUpdate.status).toBe(400);
          expect(await readPhones()).toEqual(before);
          const workerUpdate = await req(method, `${supplierUrl}/workers/${workerId}`, {
            token: adminAlphaToken, body: { workerPhone: phone },
          });
          expect(workerUpdate.status).toBe(400);
          expect(await readPhones()).toEqual(before);
        }
      }
    });

    it('supports supplier & worker CRUD, auto-code, duplicate 409, PII masking, soft-delete code reuse, RLS & RBAC', async () => {
      const tag = randomUUID().slice(0, 6).toUpperCase();
      const supCode = `SP-${tag}`;

      // Create with explicit code + bank account PII
      const c1 = await req('POST', '/api/v1/suppliers', {
        token: adminAlphaToken,
        body: {
          supplierCode: supCode,
          supplierName: `优居维保_${tag}`,
          supplierType: 'REPAIR',
          contactName: '周经理',
          contactPhone: '13812345678',
          settlementBankName: '招商银行',
          settlementAccountName: '优居维保',
          settlementAccount: '6225880100229988',
        },
      });
      expect(c1.status).toBe(201);
      const supId = c1.json.data.id as string;
      cleanupIds.suppliers.push(supId);
      expect(c1.json.data.contactPhoneMasked).toBe('138****5678');
      expect(c1.json.data.settlementAccountMasked).toBe('**** **** **** 9988');
      expect(c1.json.data.contactPhoneEncrypted).toBeUndefined();
      expect(c1.json.data.settlementAccountEncrypted).toBeUndefined();

      // Duplicate supplierCode -> 409
      const dupRes = await req('POST', '/api/v1/suppliers', {
        token: adminAlphaToken,
        body: {
          supplierCode: supCode,
          supplierName: '重复编码',
          supplierType: 'REPAIR',
          contactName: '吴师傅',
          contactPhone: '13900001111',
        },
      });
      expect(dupRes.status).toBe(409);

      // Auto-generated supplierCode when omitted
      const c2 = await req('POST', '/api/v1/suppliers', {
        token: adminAlphaToken,
        body: {
          supplierName: `自动编码装修_${tag}`,
          supplierType: 'DECORATION',
          contactName: '李工长',
          contactPhone: '13700002222',
        },
      });
      expect(c2.status).toBe(201);
      cleanupIds.suppliers.push(c2.json.data.id);
      expect(c2.json.data.supplierCode).toMatch(/^SUP-/);

      // List (paginated array) + PUT toggle
      const listRes = await req('GET', `/api/v1/suppliers?keyword=${tag}`, { token: adminAlphaToken });
      expect(listRes.status).toBe(200);
      expect(Array.isArray(listRes.json.data)).toBe(true);
      expect(listRes.json.data.length).toBeGreaterThanOrEqual(2);

      const putRes = await req('PUT', `/api/v1/suppliers/${supId}`, {
        token: adminAlphaToken,
        body: { isEnabled: false },
      });
      expect(putRes.status).toBe(200);
      expect(putRes.json.data.isEnabled).toBe(false);

      // Worker CRUD
      const wRes = await req('POST', `/api/v1/suppliers/${supId}/workers`, {
        token: adminAlphaToken,
        body: {
          supplierId: supId,
          workerName: '张电工',
          workerPhone: '13611112222',
          skillTags: ['水电维修', '灯具安装'],
        },
      });
      expect(wRes.status).toBe(201);
      const workerId = wRes.json.data.id as string;
      expect(wRes.json.data.phoneMasked).toBe('136****2222');

      const wList = await req('GET', `/api/v1/suppliers/${supId}/workers`, { token: adminAlphaToken });
      expect(wList.status).toBe(200);
      expect(wList.json.data.some((w: { id: string }) => w.id === workerId)).toBe(true);

      const wPatch = await req('PATCH', `/api/v1/suppliers/${supId}/workers/${workerId}`, {
        token: adminAlphaToken,
        body: { isEnabled: false },
      });
      expect(wPatch.status).toBe(200);
      expect(wPatch.json.data.isEnabled).toBe(false);

      // Cross-tenant 404 & RBAC 403
      const betaDel = await req('DELETE', `/api/v1/suppliers/${supId}`, { token: adminBetaToken });
      expect(betaDel.status).toBe(404);
      const agentPost = await req('POST', '/api/v1/suppliers', {
        token: agentAlphaToken,
        body: { supplierName: '无权', contactName: '无', contactPhone: '13800000000' },
      });
      expect(agentPost.status).toBe(403);

      // Soft delete frees supplierCode for reuse
      const delSup = await req('DELETE', `/api/v1/suppliers/${supId}`, { token: adminAlphaToken });
      expect(delSup.status).toBe(200);

      const recreate = await req('POST', '/api/v1/suppliers', {
        token: adminAlphaToken,
        body: {
          supplierCode: supCode,
          supplierName: `复用编码_${tag}`,
          supplierType: 'REPAIR',
          contactName: '周经理',
          contactPhone: '13812345678',
        },
      });
      expect(recreate.status).toBe(201);
      cleanupIds.suppliers.push(recreate.json.data.id);
    });
  });

  // ==========================================================================
  // F11.3 资产管理 & 集中物品工单报表 (/api/v1/assets & /api/v1/goods-work-orders)
  // ==========================================================================
  describe('F11.3 资产管理与集中物品工单报表', () => {
    it('supports assets CRUD, import, summary, excel export, room validation, RLS & RBAC', async () => {
      const tag = randomUUID().slice(0, 6).toUpperCase();

      // Negative quantity -> 400
      const badAsset = await req('POST', '/api/v1/assets', {
        token: adminAlphaToken,
        body: { roomId: DEMO_IDS.roomAlphaFocus1, assetName: '空调', categoryCode: 'APPLIANCE', quantity: -1, unitPrice: '-50.00' },
      });
      expect(badAsset.status).toBe(400);

      // Non-existent roomId -> 404
      const missingRoomAsset = await req('POST', '/api/v1/assets', {
        token: adminAlphaToken,
        body: { roomId: '99999999-9999-4999-8999-999999999999', assetName: '冰箱', categoryCode: 'APPLIANCE', quantity: 1, unitPrice: '1500.00' },
      });
      expect(missingRoomAsset.status).toBe(404);

      // Create omitting housingId & assetCode -> auto-filled
      const createRes = await req('POST', '/api/v1/assets', {
        token: adminAlphaToken,
        body: {
          roomId: DEMO_IDS.roomAlphaFocus1,
          assetName: `格力空调_${tag}`,
          categoryCode: 'APPLIANCE',
          quantity: 2,
          unitPrice: '2500.00',
        },
      });
      expect(createRes.status).toBe(201);
      const asset = createRes.json.data;
      cleanupIds.assets.push(asset.id);
      expect(asset.assetCode).toMatch(/^AST-/);
      expect(asset.housingId).toBe(DEMO_IDS.housingAlphaFocus);
      expect(asset.totalValue).toBe('5000.00');

      // Import batch
      const impRes = await req('POST', '/api/v1/assets/import', {
        token: adminAlphaToken,
        body: {
          items: [
            { roomId: DEMO_IDS.roomAlphaFocus1, assetName: `导入书桌_${tag}`, categoryCode: 'FURNITURE', quantity: 1, unitPrice: '600.00' },
          ],
        },
      });
      expect(impRes.status).toBe(200);
      expect(impRes.json.data.importedCount).toBe(1);
      cleanupIds.assets.push(...impRes.json.data.ids);

      // Summary + Export
      const sumRes = await req('GET', '/api/v1/assets/summary', { token: adminAlphaToken });
      expect(sumRes.status).toBe(200);
      expect(sumRes.json.data.totalCount).toBeGreaterThanOrEqual(2);

      const expRes = await reqBinary('/api/v1/assets/export', adminAlphaToken);
      expect(expRes.status).toBe(200);
      expect(XLSX.read(expRes.buffer, { type: 'buffer' }).SheetNames.length).toBeGreaterThanOrEqual(1);

      // Patch quantity -> recompute totalValue
      const patchRes = await req('PATCH', `/api/v1/assets/${asset.id}`, {
        token: adminAlphaToken,
        body: { assetStatus: 'IDLE', quantity: 3 },
      });
      expect(patchRes.status).toBe(200);
      expect(patchRes.json.data.assetStatus).toBe('IDLE');
      expect(patchRes.json.data.totalValue).toBe('7500.00');

      // Cross-tenant 404 & RBAC 403
      expect((await req('DELETE', `/api/v1/assets/${asset.id}`, { token: adminBetaToken })).status).toBe(404);
      expect((await req('DELETE', `/api/v1/assets/${asset.id}`, { token: agentAlphaToken })).status).toBe(403);
      expect((await req('DELETE', `/api/v1/assets/${asset.id}`, { token: adminAlphaToken })).status).toBe(200);
    });

    it('enforces CENTRALIZED-only rule on goods-work-orders, supports Chinese/code channelSource, statistics, export, RLS & RBAC', async () => {
      const tag = randomUUID().slice(0, 6).toUpperCase();

      // Non-centralized WHOLE room MUST be rejected (400)
      const wholeReject = await req('POST', '/api/v1/goods-work-orders', {
        token: adminAlphaToken,
        body: {
          storeId: DEMO_IDS.storePudong,
          housingId: DEMO_IDS.housingAlphaWhole,
          roomId: DEMO_IDS.roomAlphaWhole1,
          roomAddress: '整租房间拦截测试',
          operationType: 'ADD_ITEM',
          channelSource: 'NEW_PURCHASE',
          itemName: '洗衣机',
          quantity: 1,
          unitPrice: '1200.00',
        },
      });
      expect(wholeReject.status).toBe(400);

      // Create ADD_ITEM (Chinese label) & REPLACE_ITEM (code)
      const g1 = await req('POST', '/api/v1/goods-work-orders', {
        token: adminAlphaToken,
        body: {
          storeId: DEMO_IDS.storeXuhui,
          housingId: DEMO_IDS.housingAlphaFocus,
          roomId: DEMO_IDS.roomAlphaFocus1,
          roomAddress: `集中公寓 101_${tag}`,
          operationType: 'ADD_ITEM',
          channelSource: '全新购买',
          itemName: `智能电视_${tag}`,
          quantity: 2,
          unitPrice: '1200.00',
          handlerMemberId: DEMO_IDS.memberAlphaMgr,
        },
      });
      expect(g1.status).toBe(201);
      cleanupIds.goodsWorkOrders.push(g1.json.data.id);
      expect(g1.json.data.totalAmount).toBe('2400.00');
      expect(g1.json.data.handlerName).toBeTruthy();

      const g2 = await req('POST', '/api/v1/goods-work-orders', {
        token: adminAlphaToken,
        body: {
          storeId: DEMO_IDS.storeXuhui,
          housingId: DEMO_IDS.housingAlphaFocus,
          roomId: DEMO_IDS.roomAlphaFocus1,
          targetRoomId: DEMO_IDS.roomAlphaFocus2,
          roomAddress: `集中公寓 101_${tag}`,
          operationType: 'REPLACE_ITEM',
          channelSource: 'MOVE_FROM_OTHER_ROOM',
          itemName: `实木书桌_${tag}`,
          quantity: 1,
          unitPrice: '600.00',
        },
      });
      expect(g2.status).toBe(201);
      cleanupIds.goodsWorkOrders.push(g2.json.data.id);
      expect(g2.json.data.channelSourceLabel).toBe('其他房间搬入');

      // List returns paginated Array in data + Statistics + Export
      const listRes = await req('GET', `/api/v1/goods-work-orders?roomId=${DEMO_IDS.roomAlphaFocus1}`, {
        token: adminAlphaToken,
      });
      expect(listRes.status).toBe(200);
      expect(Array.isArray(listRes.json.data)).toBe(true);

      const statsRes = await req('GET', '/api/v1/goods-work-orders/statistics', { token: adminAlphaToken });
      expect(statsRes.status).toBe(200);
      expect(statsRes.json.data.totalCount).toBeGreaterThanOrEqual(2);
      expect(statsRes.json.data.byOperationType.ADD_ITEM).toBeGreaterThanOrEqual(1);

      const expRes = await reqBinary('/api/v1/goods-work-orders/export', adminAlphaToken);
      expect(expRes.status).toBe(200);
      expect(XLSX.read(expRes.buffer, { type: 'buffer' }).SheetNames.length).toBeGreaterThanOrEqual(1);

      // Patch status COMPLETED -> CANCELLED rejected? Wait: PENDING -> CANCELLED -> COMPLETED rejected (409)
      const cancelG2 = await req('PATCH', `/api/v1/goods-work-orders/${g2.json.data.id}`, {
        token: adminAlphaToken,
        body: { orderStatus: 'CANCELLED' },
      });
      expect(cancelG2.status).toBe(200);
      const reopenG2 = await req('PATCH', `/api/v1/goods-work-orders/${g2.json.data.id}`, {
        token: adminAlphaToken,
        body: { orderStatus: 'COMPLETED' },
      });
      expect(reopenG2.status).toBe(409);

      // Cross-tenant 404 & RBAC 403
      expect((await req('DELETE', `/api/v1/goods-work-orders/${g1.json.data.id}`, { token: adminBetaToken })).status).toBe(404);
      expect(
        (
          await req('POST', '/api/v1/goods-work-orders', {
            token: agentAlphaToken,
            body: {
              roomId: DEMO_IDS.roomAlphaFocus1,
              roomAddress: '无权',
              operationType: 'ADD_ITEM',
              channelSource: 'NEW_PURCHASE',
              itemName: '椅子',
            },
          })
        ).status,
      ).toBe(403);
    });
  });

  // ==========================================================================
  // F10.1 巡房管理 (/api/v1/patrol)
  // ==========================================================================
  describe('F10.1 巡房管理 (/api/v1/patrol)', () => {
    it('persists ruleMode & butlerMemberId, auto-resolves butler on tasks, enforces pending-only complete/cancel/change-user & QFT period stats', async () => {
      const tag = randomUUID().slice(0, 6).toUpperCase();

      // Cross-tenant 404 on seeded patrol rule
      expect(
        (
          await req('PATCH', `/api/v1/patrol/rules/${EXT_IDS.patrolRule1}`, {
            token: adminBetaToken,
            body: { ruleName: '越权', assigneeName: '越权' },
          })
        ).status,
      ).toBe(404);

      // Create rule with BUTLER_ALL + butlerMemberId
      const ruleRes = await req('POST', '/api/v1/patrol/rules', {
        token: adminAlphaToken,
        body: {
          ruleName: `M3巡房计划_${tag}`,
          businessType: 'WHOLE',
          storeId: DEMO_IDS.storePudong,
          cycleType: 'MONTHLY',
          ruleMode: 'BUTLER_ALL',
          butlerMemberId: DEMO_IDS.memberAlphaMgr,
          checklistItems: [{ itemName: '水电气阀门', required: true }],
          assigneeName: '浦东管家',
          isActive: true,
        },
      });
      expect(ruleRes.status).toBe(201);
      const ruleId = ruleRes.json.data.id as string;
      cleanupIds.patrolRules.push(ruleId);
      expect(ruleRes.json.data.ruleMode).toBe('BUTLER_ALL');
      expect(ruleRes.json.data.butlerMemberId).toBe(DEMO_IDS.memberAlphaMgr);

      // Generate tasks from rule
      const genRes = await req('POST', `/api/v1/patrol/rules/${ruleId}/generate`, {
        token: adminAlphaToken,
        body: { scheduledDate: '2026-12-10', limit: 2 },
      });
      expect(genRes.status).toBe(200);
      expect(genRes.json.data.createdCount).toBeGreaterThanOrEqual(1);
      cleanupIds.patrolTasks.push(...genRes.json.data.taskIds);

      // Create task omitting butlerMemberId -> auto-resolves from room/housing
      const createTaskRes = await req('POST', '/api/v1/patrol/tasks', {
        token: adminAlphaToken,
        body: {
          ruleId,
          roomId: DEMO_IDS.roomAlphaWhole1,
          roomAddress: `自动管家巡房_${tag}`,
          storeId: DEMO_IDS.storePudong,
          inspectorName: '巡房员A',
          scheduledDate: '2026-12-15',
        },
      });
      expect(createTaskRes.status).toBe(201);
      const taskId = createTaskRes.json.data.id as string;
      cleanupIds.patrolTasks.push(taskId);
      expect(createTaskRes.json.data.housingId).toBe(DEMO_IDS.housingAlphaWhole);
      expect(createTaskRes.json.data.triggerMode).toBe('MANUAL');
      expect(createTaskRes.json.data.resultStatus).toBe('NOT_STARTED');

      // Change user (RBAC 403 for agentAlpha, 200 for adminAlpha)
      const agentChange = await req('POST', `/api/v1/patrol/tasks/${taskId}/change-user`, {
        token: agentAlphaToken,
        body: { butlerMemberId: DEMO_IDS.memberAlphaMgr },
      });
      expect(agentChange.status).toBe(403);

      const changeUserRes = await req('POST', `/api/v1/patrol/tasks/${taskId}/change-user`, {
        token: adminAlphaToken,
        body: { butlerMemberId: DEMO_IDS.memberAlphaMgr, inspectorName: '改派管家' },
      });
      expect(changeUserRes.status).toBe(200);
      expect(changeUserRes.json.data.butlerMemberId).toBe(DEMO_IDS.memberAlphaMgr);
      expect(changeUserRes.json.data.inspectorName).toBe('改派管家');

      // Complete task -> second complete rejected (409)
      const comp1 = await req('POST', `/api/v1/patrol/tasks/${taskId}/complete`, {
        token: adminAlphaToken,
        body: { status: 'COMPLETED', score: 95, checkResults: [{ itemName: '水电气阀门', passed: true }] },
      });
      expect(comp1.status).toBe(200);
      expect(comp1.json.data.resultStatus).toBe('NORMAL');

      const comp2 = await req('POST', `/api/v1/patrol/tasks/${taskId}/complete`, {
        token: adminAlphaToken,
        body: { status: 'COMPLETED', score: 90 },
      });
      expect(comp2.status).toBe(409);

      // Cancel task test
      const cancelTarget = await req('POST', '/api/v1/patrol/tasks', {
        token: adminAlphaToken,
        body: { roomId: DEMO_IDS.roomAlphaWhole1, roomAddress: `取消任务_${tag}`, inspectorName: '巡房员', scheduledDate: '2026-12-20' },
      });
      expect(cancelTarget.status).toBe(201);
      cleanupIds.patrolTasks.push(cancelTarget.json.data.id);

      const cancelRes = await req('POST', `/api/v1/patrol/tasks/${cancelTarget.json.data.id}/cancel`, {
        token: adminAlphaToken,
        body: { cancelType: 'MANUAL', remark: '租客临时改期' },
      });
      expect(cancelRes.status).toBe(200);
      expect(cancelRes.json.data.status).toBe('CANCELLED');
      expect(cancelRes.json.data.resultStatus).toBe('CANCELLED_MANUAL');

      // Overview exposes QFT breakdown counts + butlerMemberId
      const overview = await req('GET', '/api/v1/patrol/overview', { token: adminAlphaToken });
      expect(overview.status).toBe(200);
      const sum = overview.json.data.summary;
      for (const k of [
        'waitForTotal',
        'waitForOverTimeTotal',
        'waitForNormalTotal',
        'doneTotal',
        'doneOverTimeTotal',
        'doneNormalTotal',
        'cancelTotal',
        'cancelManualTotal',
        'cancelAutomaticTotal',
      ]) {
        expect(typeof sum[k]).toBe('number');
      }
      expect(sum.cancelManualTotal).toBeGreaterThanOrEqual(1);
    });
  });

  // ==========================================================================
  // F10.2 维修保洁 & 排班 (/api/v1/work-orders)
  // ==========================================================================
  describe('F10.2 维修保洁与排班 (/api/v1/work-orders)', () => {
    it('supports butlerMemberId auto-resolve/update, summary aliases, legal state transitions & shift-plans CRUD', async () => {
      const tag = randomUUID().slice(0, 6).toUpperCase();

      const roomDefaults = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.room.findUnique({
          where: { id: DEMO_IDS.roomAlphaWhole1 },
          select: {
            roomButlerMemberId: true,
            butlerMemberId: true,
            housing: { select: { butlerMemberId: true } },
          },
        }),
      );
      const inheritedButlerId =
        roomDefaults?.roomButlerMemberId ?? roomDefaults?.butlerMemberId ?? roomDefaults?.housing.butlerMemberId ?? null;
      // 显式指定的管家必须与房间/房源默认继承值不同，才能独立证明「显式优先」。
      expect(inheritedButlerId).toBe(DEMO_IDS.memberAlphaAgent);
      expect(DEMO_IDS.memberAlphaAdmin).not.toBe(inheritedButlerId);

      // Create work order with explicit butlerMemberId（同店、在职，且不同于房间默认管家）
      const woRes = await req('POST', '/api/v1/work-orders', {
        token: adminAlphaToken,
        body: {
          storeId: DEMO_IDS.storePudong,
          roomId: DEMO_IDS.roomAlphaWhole1,
          kind: 'REPAIR',
          source: 'PC',
          description: `M3工单管家_${tag}`,
          collectCost: '100.00',
          partsCost: '40.00',
          butlerMemberId: DEMO_IDS.memberAlphaAdmin,
        },
      });
      expect(woRes.status).toBe(201);
      const woId = woRes.json.data.id as string;
      cleanupIds.workOrders.push(woId);
      expect(woRes.json.data.butlerMemberId).toBe(DEMO_IDS.memberAlphaAdmin);

      // Patch butlerMemberId via extended schema
      const patchWo = await req('PATCH', `/api/v1/work-orders/${woId}`, {
        token: adminAlphaToken,
        body: { butlerMemberId: DEMO_IDS.memberAlphaPending, version: 1 },
      });
      expect(patchWo.status).toBe(200);
      expect(patchWo.json.data.butlerMemberId).toBe(DEMO_IDS.memberAlphaPending);

      // List returns butlerMemberId & butlerName
      const listRes = await req('GET', `/api/v1/work-orders?butlerMemberId=${DEMO_IDS.memberAlphaPending}&keyword=${tag}`, {
        token: adminAlphaToken,
      });
      expect(listRes.status).toBe(200);
      expect(listRes.json.data.some((w: { id: string; butlerMemberId: string }) => w.id === woId && w.butlerMemberId === DEMO_IDS.memberAlphaPending)).toBe(true);

      // Summary includes QFT flat aliases
      const sumRes = await req('GET', '/api/v1/work-orders/summary', { token: adminAlphaToken });
      expect(sumRes.status).toBe(200);
      expect(typeof sumRes.json.data.wechatCount).toBe('number');
      expect(typeof sumRes.json.data.pccount).toBe('number');
      expect(typeof sumRes.json.data.appcount).toBe('number');
      expect(typeof sumRes.json.data.systemAutoCount).toBe('number');
      expect(sumRes.json.data.collectCost).toBeDefined();
      expect(sumRes.json.data.partsCost).toBeDefined();

      // Illegal transitions: REVISIT (400), SUBMITTED -> CLOSED_ARCHIVED (409)
      const revisitRes = await req('POST', `/api/v1/work-orders/${woId}/transition`, {
        token: adminAlphaToken,
        body: { nextStatus: 'REVISIT', version: 2 },
      });
      expect(revisitRes.status).toBe(400);

      const jumpRes = await req('POST', `/api/v1/work-orders/${woId}/transition`, {
        token: adminAlphaToken,
        body: { nextStatus: 'CLOSED_ARCHIVED', version: 2 },
      });
      expect(jumpRes.status).toBe(409);

      // Shift plans CRUD
      const planCreate = await req('POST', '/api/v1/work-orders/shift-plans', {
        token: adminAlphaToken,
        body: {
          memberId: DEMO_IDS.memberAlphaMgr,
          staffName: `值班维修工_${tag}`,
          storeId: DEMO_IDS.storePudong,
          shiftType: 'MORNING',
          startTime: '08:30',
          endTime: '17:30',
          maxOrders: 12,
        },
      });
      expect(planCreate.status).toBe(201);
      const planId = planCreate.json.data.id as string;
      cleanupIds.shiftPlans.push(planId);

      const planList = await req('GET', '/api/v1/work-orders/shift-plans', { token: adminAlphaToken });
      expect(planList.status).toBe(200);
      expect(planList.json.data.items.some((p: { id: string }) => p.id === planId)).toBe(true);

      const planPut = await req('PUT', `/api/v1/work-orders/shift-plans/${planId}`, {
        token: adminAlphaToken,
        body: { maxOrders: 15 },
      });
      expect(planPut.status).toBe(200);
      expect(planPut.json.data.maxOrders).toBe(15);

      const planDel = await req('DELETE', `/api/v1/work-orders/shift-plans/${planId}`, { token: adminAlphaToken });
      expect(planDel.status).toBe(200);
    });
  });

  // ==========================================================================
  // F10.3 智能硬件 (/api/v1/iot)
  // ==========================================================================
  describe('F10.3 智能硬件统一控制台与异常通知角色拆分 (/api/v1/iot)', () => {
    it('supports unified 4-device console, duplicate serial 409, abnormalNotifyRoles, notify-targets role split & offline command guard', async () => {
      const tag = randomUUID().slice(0, 6).toUpperCase();

      // Create synthetic housing/room/contract with distinct butler, inSalesman, outSalesman directly via withTenant
      const tempIds = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        const h = await tx.housing.create({
          data: {
            companyId: DEMO_IDS.companyAlpha,
            storeId: DEMO_IDS.storePudong,
            communityId: DEMO_IDS.communityAlpha1,
            businessType: 'WHOLE',
            houseCode: `IOT-${tag}`,
            doorNumber: `IOT-${tag}`,
            salesmanMemberId: DEMO_IDS.memberAlphaAdmin, // inSalesman
            butlerMemberId: DEMO_IDS.memberAlphaMgr, // butler
          },
        });
        const r = await tx.room.create({
          data: {
            companyId: DEMO_IDS.companyAlpha,
            housingId: h.id,
            storeId: DEMO_IDS.storePudong,
            businessType: 'WHOLE',
            houseCode: h.houseCode,
            roomNumber: '整套',
            pricingAmount: '3200.00',
            salesmanMemberId: DEMO_IDS.memberAlphaAgent, // outSalesman
            butlerMemberId: DEMO_IDS.memberAlphaMgr,
          },
        });
        return { housingId: h.id, roomId: r.id };
      });
      cleanupIds.housings.push(tempIds.housingId);
      cleanupIds.rooms.push(tempIds.roomId);

      // Bind 4 device types
      const serialLock = `M3-LCK-${tag}`;
      const types = ['SMART_LOCK', 'ELECTRICITY_METER', 'COLD_WATER_METER', 'HOT_WATER_METER'] as const;
      const devIds: Record<string, string> = {};
      for (const dt of types) {
        const serial = dt === 'SMART_LOCK' ? serialLock : `M3-${dt.slice(0, 4)}-${tag}`;
        const dRes = await req('POST', '/api/v1/iot/devices', {
          token: adminAlphaToken,
          body: {
            vendorAccountId: EXT_IDS.vendorScienerAlpha,
            storeId: DEMO_IDS.storePudong,
            housingId: tempIds.housingId,
            roomId: tempIds.roomId,
            deviceType: dt,
            deviceSerialNo: serial,
            payModel: dt === 'SMART_LOCK' ? null : 'PREPAID',
            unitPrice: dt === 'SMART_LOCK' ? null : '1.0000',
            autoAuthorizeFlag: true,
          },
        });
        expect(dRes.status).toBe(201);
        cleanupIds.iotDevices.push(dRes.json.data.id);
        devIds[dt] = dRes.json.data.id;
      }

      // Duplicate serial -> 409
      const dupDev = await req('POST', '/api/v1/iot/devices', {
        token: adminAlphaToken,
        body: {
          vendorAccountId: EXT_IDS.vendorScienerAlpha,
          deviceType: 'SMART_LOCK',
          deviceSerialNo: serialLock,
        },
      });
      expect(dupDev.status).toBe(409);

      // Invalid role -> 400
      const badRole = await req('PATCH', `/api/v1/iot/devices/${devIds.SMART_LOCK}`, {
        token: adminAlphaToken,
        body: { abnormalNotifyRoles: ['INVALID_TARGET_ROLE'] },
      });
      expect(badRole.status).toBe(400);

      // Valid role update
      const goodRole = await req('PATCH', `/api/v1/iot/devices/${devIds.SMART_LOCK}`, {
        token: adminAlphaToken,
        body: { abnormalNotifyRoles: ['BUTLER', 'IN_SALESMAN', 'OUT_SALESMAN'] },
      });
      expect(goodRole.status).toBe(200);
      expect(goodRole.json.data.abnormalNotifyRoles).toEqual(['BUTLER', 'IN_SALESMAN', 'OUT_SALESMAN']);

      // PUT /utility-rules persists abnormalNotifyRoles & syncs room meter
      const putRule = await req('PUT', '/api/v1/iot/utility-rules', {
        token: adminAlphaToken,
        body: {
          scopeType: 'ROOM',
          scopeId: tempIds.roomId,
          utilityType: 'ELECTRICITY_METER',
          payModel: 'PREPAID',
          accountMode: 'DEVICE',
          basePrice: '0.8500',
          surchargePrice: '0.0000',
          abnormalNotifyRoles: ['BUTLER', 'IN_SALESMAN', 'OUT_SALESMAN'],
        },
      });
      expect(putRule.status).toBe(200);
      expect(putRule.json.data.abnormalNotifyRoles).toEqual(['BUTLER', 'IN_SALESMAN', 'OUT_SALESMAN']);
      cleanupIds.utilityRules.push({ scopeType: 'ROOM', scopeId: tempIds.roomId, utilityType: 'ELECTRICITY_METER' });

      // GET /devices/:id/notify-targets resolves 3 distinct roles
      const targetsRes = await req('GET', `/api/v1/iot/devices/${devIds.ELECTRICITY_METER}/notify-targets`, {
        token: adminAlphaToken,
      });
      expect(targetsRes.status).toBe(200);
      expect(targetsRes.json.data.butlerMemberId).toBe(DEMO_IDS.memberAlphaMgr);
      expect(targetsRes.json.data.inSalesmanMemberId).toBe(DEMO_IDS.memberAlphaAdmin);
      expect(targetsRes.json.data.outSalesmanMemberId).toBe(DEMO_IDS.memberAlphaAgent);
      expect(targetsRes.json.data.recipients.length).toBe(3);

      // Unified 4-device console & abnormal stats
      for (const unifiedType of ['LOCK', 'ELECTRIC_METER', 'COLD_WATER_METER', 'HOT_WATER_METER']) {
        const uRes = await req('GET', `/api/v1/iot/unified/${unifiedType}`, { token: adminAlphaToken });
        expect(uRes.status).toBe(200);
        expect(Array.isArray(uRes.json.data.items)).toBe(true);
      }
      expect((await req('GET', '/api/v1/iot/unified/UNKNOWN_DEVICE', { token: adminAlphaToken })).status).toBe(400);
      expect((await req('GET', '/api/v1/iot/unified/LOCK', { token: agentAlphaToken })).status).toBe(403);
      expect((await req('GET', '/api/v1/iot/devices/abnormal-stats', { token: adminAlphaToken })).status).toBe(200);

      // Offline command rejection (409)
      await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.smartDevice.update({ where: { id: devIds.SMART_LOCK }, data: { onlineState: 0 } });
      });
      const offlineCmd = await req('POST', `/api/v1/iot/devices/${devIds.SMART_LOCK}/commands`, {
        token: adminAlphaToken,
        body: { commandType: 'UNLOCK' },
      });
      expect(offlineCmd.status).toBe(409);
    });
  });

  // ==========================================================================
  // F10.4 批量核验 (/api/v1/property-verify) & F10.5 酒店订单 (/api/v1/hotel-orders)
  // ==========================================================================
  describe('F10.4 批量核验与 F10.5 酒店订单', () => {
    it('returns statusCounts 0..3 and room filing readiness before/after batch & filing', async () => {
      const tag = randomUUID().slice(0, 6).toUpperCase();
      const tempIds = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        const h = await tx.housing.create({
          data: {
            companyId: DEMO_IDS.companyAlpha,
            storeId: DEMO_IDS.storePudong,
            communityId: DEMO_IDS.communityAlpha1,
            businessType: 'WHOLE',
            houseCode: `VER-${tag}`,
            doorNumber: `VER-${tag}`,
          },
        });
        const r = await tx.room.create({
          data: {
            companyId: DEMO_IDS.companyAlpha,
            housingId: h.id,
            storeId: DEMO_IDS.storePudong,
            businessType: 'WHOLE',
            houseCode: h.houseCode,
            roomNumber: '101',
            pricingAmount: '2800.00',
          },
        });
        return { housingId: h.id, roomId: r.id };
      });
      cleanupIds.housings.push(tempIds.housingId);
      cleanupIds.rooms.push(tempIds.roomId);

      const beforeReady = await req('GET', `/api/v1/property-verify/rooms/${tempIds.roomId}/readiness`, {
        token: adminAlphaToken,
      });
      expect(beforeReady.status).toBe(200);
      expect(beforeReady.json.data.houseDeclareReadyForRegister).toBe(false);
      expect(beforeReady.json.data.verifyStatusCode).toBe(0);

      const batchRes = await req('POST', '/api/v1/property-verify/batch', {
        token: adminAlphaToken,
        body: { roomIds: [tempIds.roomId], cityName: '上海市', verifyChannel: '上海租赁监管平台' },
      });
      expect(batchRes.status).toBe(200);
      const verifyId = batchRes.json.data.ids[0] as string;
      cleanupIds.verifyRecords.push(verifyId);

      const fileRes = await req('POST', `/api/v1/property-verify/${verifyId}/filing`, {
        token: adminAlphaToken,
        body: { filingNo: `WQ-${tag}` },
      });
      expect(fileRes.status).toBe(200);
      expect(fileRes.json.data.houseDeclareReadyForRegister).toBe(true);

      const afterReady = await req('GET', `/api/v1/property-verify/rooms/${tempIds.roomId}/readiness`, {
        token: adminAlphaToken,
      });
      expect(afterReady.status).toBe(200);
      expect(afterReady.json.data.houseDeclareReadyForRegister).toBe(true);
      expect(afterReady.json.data.verifyStatusCode).toBe(2);

      const overviewRes = await req('GET', '/api/v1/property-verify/overview', { token: adminAlphaToken });
      expect(overviewRes.status).toBe(200);
      expect(overviewRes.json.data.summary.statusCounts).toBeDefined();
      expect(typeof overviewRes.json.data.summary.statusCounts['0']).toBe('number');
      expect(typeof overviewRes.json.data.summary.statusCounts['2']).toBe('number');
    });

    it('supports hotel-orders calculator, roomTypeName linkage, RESERVED->CHECK_OUT 409, and EARLY_CHECKOUT prorating + FinanceBill', async () => {
      const tag = randomUUID().slice(0, 6).toUpperCase();

      // Price calculator
      const calcRes = await req('POST', '/api/v1/hotel-orders/calculator', {
        token: adminAlphaToken,
        body: {
          checkInDate: '2026-12-01',
          checkOutDate: '2026-12-04',
          nightlyRate: '220.00',
          depositAmount: '200.00',
          discountAmount: '60.00',
        },
      });
      expect(calcRes.status).toBe(200);
      expect(calcRes.json.data.nights).toBe(3);
      expect(calcRes.json.data.roomFeeTotal).toBe('660.00');
      expect(calcRes.json.data.totalAmount).toBe('600.00');
      expect(calcRes.json.data.payableAmount).toBe('800.00');

      // Create hotel order
      const createRes = await req('POST', '/api/v1/hotel-orders', {
        token: adminAlphaToken,
        body: {
          roomId: DEMO_IDS.roomAlphaFocus1,
          roomTypeName: '豪华阳光大床房',
          roomAddress: `集中公寓日租_${tag}`,
          storeId: DEMO_IDS.storeXuhui,
          channelSource: 'MEITUAN',
          guestName: `李短租_${tag}`,
          guestPhone: '13912345678',
          checkInDate: '2026-12-01',
          checkOutDate: '2026-12-04',
          nightlyRate: '200.00',
          depositAmount: '200.00',
          paidAmount: '600.00',
        },
      });
      expect(createRes.status).toBe(201);
      const orderId = createRes.json.data.id as string;
      cleanupIds.hotelOrders.push(orderId);
      expect(createRes.json.data.roomTypeName).toBe('豪华阳光大床房');
      expect(createRes.json.data.nights).toBe(3);
      expect(createRes.json.data.totalAmount).toBe('600.00');

      // RESERVED -> CHECK_OUT MUST fail with 409 (F10-B5)
      const skipCheckIn = await req('POST', `/api/v1/hotel-orders/${orderId}/transition`, {
        token: adminAlphaToken,
        body: { action: 'CHECK_OUT', postToFinance: false },
      });
      expect(skipCheckIn.status).toBe(409);

      // CHECK_IN
      const checkIn = await req('POST', `/api/v1/hotel-orders/${orderId}/transition`, {
        token: adminAlphaToken,
        body: { action: 'CHECK_IN', postToFinance: false },
      });
      expect(checkIn.status).toBe(200);
      expect(checkIn.json.data.orderStatus).toBe('CHECKED_IN');

      // EARLY_CHECKOUT prorating to 2 nights (2026-12-03) + FinanceBill
      const checkOut = await req('POST', `/api/v1/hotel-orders/${orderId}/transition`, {
        token: adminAlphaToken,
        body: {
          action: 'CHECK_OUT',
          checkoutType: 'EARLY_CHECKOUT',
          actualCheckOutDate: '2026-12-03',
          postToFinance: true,
        },
      });
      expect(checkOut.status).toBe(200);
      expect(checkOut.json.data.orderStatus).toBe('CHECKED_OUT');
      expect(checkOut.json.data.nights).toBe(2);
      expect(checkOut.json.data.totalAmount).toBe('400.00');
      expect(checkOut.json.data.financeBillId).toBeTruthy();
      cleanupIds.financeBills.push(checkOut.json.data.financeBillId);

      // List returns roomTypeName & masked guestPhone
      const listRes = await req('GET', `/api/v1/hotel-orders?keyword=${createRes.json.data.orderNo}`, {
        token: adminAlphaToken,
      });
      expect(listRes.status).toBe(200);
      const saved = listRes.json.data.items.find((o: { id: string }) => o.id === orderId);
      expect(saved?.roomTypeName).toBe('豪华阳光大床房');
      expect(saved?.guestPhoneMasked).toBe('139****5678');
    });
  });

  // ==========================================================================
  // Iteration 2: Gate 1 对抗缺陷与边界观察全量回归
  // ==========================================================================
  describe('Iteration 2: Challenger & Reviewer Remediation Regressions', () => {
    const fakeUuid = '99999999-9999-4999-8999-999999999999';

    it('[HIGH-1] validates all foreign keys before Prisma write (returns 404 NOT_FOUND, zero 500 P2003 / invalid 201)', async () => {
      const tag = randomUUID().slice(0, 6).toUpperCase();

      // 1. goods-work-orders: fake storeId -> 404 (not 500)
      const gwoFakeStore = await req('POST', '/api/v1/goods-work-orders', {
        token: adminAlphaToken,
        body: {
          storeId: fakeUuid,
          roomId: DEMO_IDS.roomAlphaFocus1,
          roomAddress: `FK测试_${tag}`,
          operationType: 'ADD_ITEM',
          channelSource: 'NEW_PURCHASE',
          itemName: '电视',
          quantity: 1,
          unitPrice: '500.00',
        },
      });
      expect(gwoFakeStore.status).toBe(404);

      // 2. patrol/tasks: fake ruleId, storeId, housingId -> 404 (not 500)
      const patrolFakeRule = await req('POST', '/api/v1/patrol/tasks', {
        token: adminAlphaToken,
        body: {
          ruleId: fakeUuid,
          roomId: DEMO_IDS.roomAlphaWhole1,
          roomAddress: `FK巡房_${tag}`,
          inspectorName: '巡房员',
          scheduledDate: '2026-12-20',
        },
      });
      expect(patrolFakeRule.status).toBe(404);

      const patrolFakeStore = await req('POST', '/api/v1/patrol/tasks', {
        token: adminAlphaToken,
        body: {
          storeId: fakeUuid,
          roomId: DEMO_IDS.roomAlphaWhole1,
          roomAddress: `FK门店巡房_${tag}`,
          inspectorName: '巡房员',
          scheduledDate: '2026-12-20',
        },
      });
      expect(patrolFakeStore.status).toBe(404);

      const patrolFakeHousing = await req('POST', '/api/v1/patrol/tasks', {
        token: adminAlphaToken,
        body: {
          housingId: fakeUuid,
          roomId: DEMO_IDS.roomAlphaWhole1,
          roomAddress: `FK房源巡房_${tag}`,
          inspectorName: '巡房员',
          scheduledDate: '2026-12-20',
        },
      });
      expect(patrolFakeHousing.status).toBe(404);

      // patrol/rules: fake storeId -> 404
      const ruleFakeStore = await req('POST', '/api/v1/patrol/rules', {
        token: adminAlphaToken,
        body: {
          ruleName: `FK规则_${tag}`,
          businessType: 'WHOLE',
          storeId: fakeUuid,
          cycleType: 'MONTHLY',
          assigneeName: '巡房管家',
          isActive: true,
        },
      });
      expect(ruleFakeStore.status).toBe(404);

      // 3. work-orders: fake storeId -> 404 (not 500)
      const woFakeStore = await req('POST', '/api/v1/work-orders', {
        token: adminAlphaToken,
        body: {
          storeId: fakeUuid,
          roomId: DEMO_IDS.roomAlphaWhole1,
          kind: 'REPAIR',
          source: 'PC',
          description: `FK维修_${tag}`,
        },
      });
      expect(woFakeStore.status).toBe(404);

      // 4. hotel-orders: fake storeId -> 404 (not 201)
      const hotelFakeStore = await req('POST', '/api/v1/hotel-orders', {
        token: adminAlphaToken,
        body: {
          storeId: fakeUuid,
          roomAddress: `FK日租_${tag}`,
          channelSource: 'DIRECT',
          guestName: '测试客',
          guestPhone: '13800001111',
          checkInDate: '2026-12-01',
          checkOutDate: '2026-12-02',
          nightlyRate: '200.00',
        },
      });
      expect(hotelFakeStore.status).toBe(404);

      // 5. decorate-reports: fake storeId on create AND update -> 404
      const decoFakeStore = await req('POST', '/api/v1/decorate-reports', {
        token: adminAlphaToken,
        body: {
          storeId: fakeUuid,
          roomAddress: `FK装修_${tag}`,
        },
      });
      expect(decoFakeStore.status).toBe(404);

      const decoValid = await req('POST', '/api/v1/decorate-reports', {
        token: adminAlphaToken,
        body: { roomAddress: `FK更新装修_${tag}` },
      });
      expect(decoValid.status).toBe(201);
      cleanupIds.decorateReports.push(decoValid.json.data.id);

      const decoPatchFakeStore = await req('PATCH', `/api/v1/decorate-reports/${decoValid.json.data.id}`, {
        token: adminAlphaToken,
        body: { storeId: fakeUuid },
      });
      expect(decoPatchFakeStore.status).toBe(404);

      // 6. assets: fake housingId (even with valid roomId) & update fake storeId -> 404
      const assetFakeHousing = await req('POST', '/api/v1/assets', {
        token: adminAlphaToken,
        body: {
          housingId: fakeUuid,
          roomId: DEMO_IDS.roomAlphaFocus1,
          assetName: `FK资产_${tag}`,
          categoryCode: 'FURNITURE',
        },
      });
      expect(assetFakeHousing.status).toBe(404);

      // 7. iot/devices: fake storeId / housingId -> 404
      const iotFakeStore = await req('POST', '/api/v1/iot/devices', {
        token: adminAlphaToken,
        body: {
          vendorAccountId: EXT_IDS.vendorScienerAlpha,
          storeId: fakeUuid,
          deviceType: 'SMART_LOCK',
          deviceSerialNo: `FK-IOT-${tag}`,
        },
      });
      expect(iotFakeStore.status).toBe(404);

      const iotFakeHousing = await req('POST', '/api/v1/iot/devices', {
        token: adminAlphaToken,
        body: {
          vendorAccountId: EXT_IDS.vendorScienerAlpha,
          housingId: fakeUuid,
          deviceType: 'SMART_LOCK',
          deviceSerialNo: `FK-IOT-H-${tag}`,
        },
      });
      expect(iotFakeHousing.status).toBe(404);
    });

    it('[HIGH-2] blocks post-to-finance on soft-deleted (404) and CANCELLED (409) work orders', async () => {
      const tag = randomUUID().slice(0, 6).toUpperCase();

      // Soft-deleted work order -> 404
      const wo1 = await req('POST', '/api/v1/work-orders', {
        token: adminAlphaToken,
        body: {
          storeId: DEMO_IDS.storePudong,
          roomId: DEMO_IDS.roomAlphaWhole1,
          kind: 'REPAIR',
          source: 'PC',
          description: `软删挂账拦截_${tag}`,
          responsibility: 'TENANT',
          collectCost: '50.00',
        },
      });
      expect(wo1.status).toBe(201);
      const wo1Id = wo1.json.data.id as string;
      cleanupIds.workOrders.push(wo1Id);

      const del1 = await req('DELETE', `/api/v1/work-orders/${wo1Id}`, { token: adminAlphaToken });
      expect(del1.status).toBe(204);

      const postDeleted = await req('POST', `/api/v1/work-orders/${wo1Id}/post-to-finance`, {
        token: adminAlphaToken,
        body: { version: 2 },
      });
      expect(postDeleted.status).toBe(404);

      // CANCELLED (non-deleted) work order -> 409
      const wo2 = await req('POST', '/api/v1/work-orders', {
        token: adminAlphaToken,
        body: {
          storeId: DEMO_IDS.storePudong,
          roomId: DEMO_IDS.roomAlphaWhole1,
          kind: 'REPAIR',
          source: 'PC',
          description: `取消挂账拦截_${tag}`,
          responsibility: 'TENANT',
          collectCost: '80.00',
        },
      });
      expect(wo2.status).toBe(201);
      const wo2Id = wo2.json.data.id as string;
      cleanupIds.workOrders.push(wo2Id);

      const cancel2 = await req('POST', `/api/v1/work-orders/${wo2Id}/transition`, {
        token: adminAlphaToken,
        body: { nextStatus: 'CANCELLED', version: 1 },
      });
      expect(cancel2.status).toBe(200);

      const postCancelled = await req('POST', `/api/v1/work-orders/${wo2Id}/post-to-finance`, {
        token: adminAlphaToken,
        body: { version: 2 },
      });
      expect(postCancelled.status).toBe(409);
    });

    it('[HIGH-3] enforces LEASE_BATCH_CHECK_OPERATE & LEASE_HOTEL_ORDER_OPERATE (agentAlpha gets 403)', async () => {
      const verifyWrite = await req('POST', '/api/v1/property-verify/batch', {
        token: agentAlphaToken,
        body: { roomIds: [DEMO_IDS.roomAlphaWhole1], cityName: '上海市', verifyChannel: '上海监管平台' },
      });
      expect(verifyWrite.status).toBe(403);

      const hotelWrite = await req('POST', '/api/v1/hotel-orders', {
        token: agentAlphaToken,
        body: {
          roomAddress: '越权日租订单',
          channelSource: 'DIRECT',
          guestName: '测试客',
          guestPhone: '13800002222',
          checkInDate: '2026-12-01',
          checkOutDate: '2026-12-02',
          nightlyRate: '200.00',
        },
      });
      expect(hotelWrite.status).toBe(403);
    });

    it('[MEDIUM-1] rejects non-numeric / non-positive pagination params with 400 VALIDATION_ERROR across all 7 paginated endpoints', async () => {
      const endpoints = [
        '/api/v1/decorate-reports',
        '/api/v1/suppliers',
        '/api/v1/assets',
        '/api/v1/goods-work-orders',
        '/api/v1/work-orders',
        '/api/v1/iot/devices',
        '/api/v1/iot/unified/LOCK',
      ];
      for (const ep of endpoints) {
        const resAlpha = await req('GET', `${ep}?page=abc&pageSize=xyz`, { token: adminAlphaToken });
        expect(resAlpha.status).toBe(400);
        const resZero = await req('GET', `${ep}?page=0&pageSize=-1`, { token: adminAlphaToken });
        expect(resZero.status).toBe(400);
      }
    });

    it('[MEDIUM-2] respects device-level PATCH abnormalNotifyRoles over room utility rule & requires scopeId for non-COMPANY rules', async () => {
      const tag = randomUUID().slice(0, 6).toUpperCase();

      // Missing scopeId for scopeType='ROOM' -> 400
      const missingScope = await req('PUT', '/api/v1/iot/utility-rules', {
        token: adminAlphaToken,
        body: {
          scopeType: 'ROOM',
          utilityType: 'ELECTRICITY_METER',
          payModel: 'PREPAID',
          accountMode: 'DEVICE',
          basePrice: '1.0000',
          surchargePrice: '0.0000',
        },
      });
      expect(missingScope.status).toBe(400);

      // Non-existent scopeId -> 404
      const fakeScope = await req('PUT', '/api/v1/iot/utility-rules', {
        token: adminAlphaToken,
        body: {
          scopeType: 'ROOM',
          scopeId: fakeUuid,
          utilityType: 'ELECTRICITY_METER',
          payModel: 'PREPAID',
          accountMode: 'DEVICE',
          basePrice: '1.0000',
          surchargePrice: '0.0000',
        },
      });
      expect(fakeScope.status).toBe(404);

      // Create temp housing/room/device, apply room rule, then PATCH device -> notify-targets MUST reflect device's updated roles
      const tempIds = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        const h = await tx.housing.create({
          data: {
            companyId: DEMO_IDS.companyAlpha,
            storeId: DEMO_IDS.storePudong,
            communityId: DEMO_IDS.communityAlpha1,
            businessType: 'WHOLE',
            houseCode: `M2-${tag}`,
            doorNumber: `M2-${tag}`,
            salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
            butlerMemberId: DEMO_IDS.memberAlphaMgr,
          },
        });
        const r = await tx.room.create({
          data: {
            companyId: DEMO_IDS.companyAlpha,
            housingId: h.id,
            storeId: DEMO_IDS.storePudong,
            businessType: 'WHOLE',
            houseCode: h.houseCode,
            roomNumber: '整套',
            pricingAmount: '3000.00',
            salesmanMemberId: DEMO_IDS.memberAlphaAgent,
            butlerMemberId: DEMO_IDS.memberAlphaMgr,
          },
        });
        return { housingId: h.id, roomId: r.id };
      });
      cleanupIds.housings.push(tempIds.housingId);
      cleanupIds.rooms.push(tempIds.roomId);

      const devRes = await req('POST', '/api/v1/iot/devices', {
        token: adminAlphaToken,
        body: {
          vendorAccountId: EXT_IDS.vendorScienerAlpha,
          storeId: DEMO_IDS.storePudong,
          housingId: tempIds.housingId,
          roomId: tempIds.roomId,
          deviceType: 'ELECTRICITY_METER',
          deviceSerialNo: `M2-ELEC-${tag}`,
          payModel: 'PREPAID',
          unitPrice: '1.0000',
        },
      });
      expect(devRes.status).toBe(201);
      const devId = devRes.json.data.id as string;
      cleanupIds.iotDevices.push(devId);

      const putRoomRule = await req('PUT', '/api/v1/iot/utility-rules', {
        token: adminAlphaToken,
        body: {
          scopeType: 'ROOM',
          scopeId: tempIds.roomId,
          utilityType: 'ELECTRICITY_METER',
          payModel: 'PREPAID',
          accountMode: 'DEVICE',
          basePrice: '1.0000',
          surchargePrice: '0.0000',
          abnormalNotifyRoles: ['BUTLER', 'IN_SALESMAN', 'OUT_SALESMAN'],
        },
      });
      expect(putRoomRule.status).toBe(200);
      cleanupIds.utilityRules.push({ scopeType: 'ROOM', scopeId: tempIds.roomId, utilityType: 'ELECTRICITY_METER' });

      const patchDev = await req('PATCH', `/api/v1/iot/devices/${devId}`, {
        token: adminAlphaToken,
        body: { abnormalNotifyRoles: ['OUT_SALESMAN'] },
      });
      expect(patchDev.status).toBe(200);
      expect(patchDev.json.data.abnormalNotifyRoles).toEqual(['OUT_SALESMAN']);

      const notifyTargets = await req('GET', `/api/v1/iot/devices/${devId}/notify-targets`, {
        token: adminAlphaToken,
      });
      expect(notifyTargets.status).toBe(200);
      expect(notifyTargets.json.data.abnormalNotifyRoles).toEqual(['OUT_SALESMAN']);
      expect(notifyTargets.json.data.recipients).toHaveLength(1);
      expect(notifyTargets.json.data.recipients[0].role).toBe('OUT_SALESMAN');
    });

    it('[MEDIUM-3 & LOW-1] locks COMPLETED goods-work-order, rejects late EARLY_CHECKOUT, inherits butler on null, and rejects whitespace decorate-report fields', async () => {
      const tag = randomUUID().slice(0, 6).toUpperCase();

      // 1. GoodsWorkOrder COMPLETED -> PENDING / CANCELLED rejected (409)
      const gwoRes = await req('POST', '/api/v1/goods-work-orders', {
        token: adminAlphaToken,
        body: {
          storeId: DEMO_IDS.storeXuhui,
          housingId: DEMO_IDS.housingAlphaFocus,
          roomId: DEMO_IDS.roomAlphaFocus1,
          roomAddress: `完结锁定_${tag}`,
          operationType: 'ADD_ITEM',
          channelSource: 'NEW_PURCHASE',
          itemName: '台灯',
          quantity: 1,
          unitPrice: '100.00',
        },
      });
      expect(gwoRes.status).toBe(201);
      const gwoId = gwoRes.json.data.id as string;
      cleanupIds.goodsWorkOrders.push(gwoId);

      const completeGwo = await req('PATCH', `/api/v1/goods-work-orders/${gwoId}`, {
        token: adminAlphaToken,
        body: { orderStatus: 'COMPLETED' },
      });
      expect(completeGwo.status).toBe(200);

      const revertGwo = await req('PATCH', `/api/v1/goods-work-orders/${gwoId}`, {
        token: adminAlphaToken,
        body: { orderStatus: 'PENDING' },
      });
      expect(revertGwo.status).toBe(409);

      // 2. HotelOrder EARLY_CHECKOUT actualCheckOutDate > checkOutDate -> 400
      const hOrder = await req('POST', '/api/v1/hotel-orders', {
        token: adminAlphaToken,
        body: {
          roomId: DEMO_IDS.roomAlphaFocus1,
          roomAddress: `早退日期校验_${tag}`,
          channelSource: 'DIRECT',
          guestName: '早退测试客',
          guestPhone: '13900003333',
          checkInDate: '2026-12-01',
          checkOutDate: '2026-12-03',
          nightlyRate: '200.00',
        },
      });
      expect(hOrder.status).toBe(201);
      const hOrderId = hOrder.json.data.id as string;
      cleanupIds.hotelOrders.push(hOrderId);

      expect(
        (
          await req('POST', `/api/v1/hotel-orders/${hOrderId}/transition`, {
            token: adminAlphaToken,
            body: { action: 'CHECK_IN', postToFinance: false },
          })
        ).status,
      ).toBe(200);

      const badEarly = await req('POST', `/api/v1/hotel-orders/${hOrderId}/transition`, {
        token: adminAlphaToken,
        body: {
          action: 'CHECK_OUT',
          checkoutType: 'EARLY_CHECKOUT',
          actualCheckOutDate: '2026-12-10',
          postToFinance: false,
        },
      });
      expect(badEarly.status).toBe(400);

      // 3. WorkOrder butlerMemberId: null inherits room/housing butler
      const woNullButler = await req('POST', '/api/v1/work-orders', {
        token: adminAlphaToken,
        body: {
          storeId: DEMO_IDS.storePudong,
          roomId: DEMO_IDS.roomAlphaWhole1,
          kind: 'REPAIR',
          source: 'PC',
          description: `空管家继承_${tag}`,
          butlerMemberId: null,
        },
      });
      expect(woNullButler.status).toBe(201);
      cleanupIds.workOrders.push(woNullButler.json.data.id);
      expect(woNullButler.json.data.butlerMemberId).toBeTruthy();

      // 4. DecorateReport rejects whitespace-only roomAddress / foremanName
      const blankAddr = await req('POST', '/api/v1/decorate-reports', {
        token: adminAlphaToken,
        body: { roomAddress: '   ' },
      });
      expect(blankAddr.status).toBe(400);

      const blankForeman = await req('POST', '/api/v1/decorate-reports', {
        token: adminAlphaToken,
        body: { roomAddress: `合法地址_${tag}`, foremanName: '   ' },
      });
      expect(blankForeman.status).toBe(400);
    });
  });
});

describe('供应商联系人和工人姓名拒绝含空格的掩码写回', () => {
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  let headers: { authorization: string };
  const url = '/api/v1/suppliers';

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(TenantPrismaService);
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { account: 'admin@demo.local', password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.statusCode, login.body).toBe(200);
    headers = { authorization: `Bearer ${login.json().data.tokens.accessToken}` };
  });

  afterAll(async () => {
    await app?.close();
  });

  it('PATCH 和 PUT 拒绝银行卡与旧电话掩码并保留原联系人与工人姓名', async () => {
    const contactName = '王 小明';
    const workerName = '李 小明';
    const supplier = await app.inject({
      method: 'POST', url, headers,
      payload: { supplierName: `测试-勿用 掩码写回 ${randomUUID()}`, contactName, contactPhone: '13812340000' },
    });
    expect(supplier.statusCode, supplier.body).toBe(201);
    const { id: supplierId } = supplier.json().data as { id: string };
    const supplierUrl = `${url}/${supplierId}`;
    try {
      const worker = await app.inject({
        method: 'POST', url: `${supplierUrl}/workers`, headers,
        payload: { supplierId, workerName, workerPhone: '13856780000' },
      });
      expect(worker.statusCode, worker.body).toBe(201);
      const { id: workerId } = worker.json().data as { id: string };
      for (const method of ['PATCH', 'PUT'] as const) {
        for (const maskedName of ['**** **** **** 1234', '13 ****0000']) {
          const contactEdit = await app.inject({
            method, url: supplierUrl, headers, payload: { contactName: maskedName },
          });
          expect(contactEdit.statusCode, contactEdit.body).toBe(400);
          const workerEdit = await app.inject({
            method, url: `${supplierUrl}/workers/${workerId}`, headers, payload: { workerName: maskedName },
          });
          expect(workerEdit.statusCode, workerEdit.body).toBe(400);
          const row = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
            tx.supplier.findUniqueOrThrow({
              where: { id: supplierId },
              select: { contactName: true, workers: { where: { id: workerId }, select: { workerName: true } } },
            }),
          );
          expect(row).toStrictEqual({ contactName, workers: [{ workerName }] });
        }
      }
    } finally {
      await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.supplierWorker.deleteMany({ where: { supplierId } });
        await tx.supplier.delete({ where: { id: supplierId } });
      });
    }
  });
});

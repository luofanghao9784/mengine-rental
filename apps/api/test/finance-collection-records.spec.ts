import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AUTH_CODES } from '@mengine/contracts';
import { hashPassword } from '@mengine/domain-rules';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const runTag = `测试-勿用 催收记录 ${randomUUID().slice(0, 8)}`;
const { companyAlpha, companyBeta, storePudong, storeXuhui } = DEMO_IDS;

interface CollectionRecord {
  id: string;
  billId: string;
  registeredByMemberId: string;
  registeredByName: string;
  registeredAt: string;
  remark: string;
  createdAt: string;
}

describe('账单催收记录', () => {
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  let admin: string;
  let beta: string;
  let feeSubjectId = '';
  let adminDisplayName = '';
  const createdRoleIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdBillIds: string[] = [];

  async function req(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    token?: string,
    body?: unknown,
  ) {
    const res = await app.inject({
      method,
      url,
      headers: {
        ...(token && { authorization: `Bearer ${token}` }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
        'idempotency-key': randomUUID(),
      },
      payload: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.statusCode, json: res.json() };
  }

  async function login(account: string, companyId: string = companyAlpha) {
    const res = await req('POST', '/api/v1/auth/login', undefined, {
      account,
      companyId,
      password: process.env.E2E_SEED_PASSWORD,
    });
    expect(res.status).toBe(200);
    return res.json.data.tokens.accessToken as string;
  }

  async function mint(name: string, dataRange: 'STORE' | 'SELF', authCodes: string[]) {
    const password = process.env.E2E_SEED_PASSWORD;
    if (!password) throw new Error('E2E_SEED_PASSWORD is required');
    const username = `${runTag}-${name}`;
    const role = await prisma.withTenant(companyAlpha, async (tx) => {
      const permissions = await tx.platformPermissionCatalog.findMany({
        where: { authCode: { in: authCodes } },
      });
      expect(permissions.map((permission) => permission.authCode).sort()).toEqual([...authCodes].sort());
      return tx.positionRole.create({
        data: {
          companyId: companyAlpha,
          roleCode: `${runTag}-${name}`,
          roleName: `${runTag} ${name}`,
          dataRange,
          permissions: {
            create: permissions.map((permission) => ({
              companyId: companyAlpha,
              authCode: permission.authCode,
              permissionId: permission.id,
            })),
          },
        },
      });
    });
    createdRoleIds.push(role.id);

    const userId = randomUUID();
    await prisma.withTenant(companyAlpha, async (tx) => {
      await tx.userAccount.create({
        data: {
          id: userId,
          username,
          realName: username,
          passwordHash: hashPassword(password),
          phoneEncrypted: username,
          phoneHash: userId,
          phoneMasked: '138****0000',
        },
      });
      await tx.companyMember.create({
        data: {
          companyId: companyAlpha,
          userId,
          positionId: role.id,
          storeId: storePudong,
          departmentId: DEMO_IDS.deptAlphaPudong,
          userNumber: username,
          displayName: username,
        },
      });
    });
    createdUserIds.push(userId);
    return login(username);
  }

  async function createBill(name: string, storeId: string = storePudong) {
    const res = await req('POST', '/api/v1/finance/bills', admin, {
      storeId,
      tradeDirection: 'RECEIVABLE',
      sourceType: 'MANUAL_ENTRY',
      counterpartyType: 'OTHER',
      counterpartyName: name,
      propertyAddressSnapshot: '测试-勿用 小区 1 幢 101',
      tradeDate: new Date().toISOString().slice(0, 10),
      items: [
        {
          feeSubjectId,
          itemTradeDate: new Date().toISOString().slice(0, 10),
          amount: '100.00',
          costBearingParty: 'TENANT',
          remark: '测试-勿用 催收记录账单',
        },
      ],
    });
    expect(res.status).toBe(201);
    createdBillIds.push(res.json.data.id);
    return res.json.data.id as string;
  }

  async function createRecord(token: string, billId: string, remark: string) {
    return req('POST', `/api/v1/finance/bills/${billId}/collection-records`, token, { remark });
  }

  async function listRecords(token: string, billId: string, all = false) {
    const suffix = all ? '?all=true' : '';
    return req('GET', `/api/v1/finance/bills/${billId}/collection-records${suffix}`, token);
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(
      AppModule,
      new FastifyAdapter({ logger: false }),
      { logger: false },
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(TenantPrismaService);

    admin = await login('admin@demo.local');
    beta = await login('admin@demo.local', companyBeta);
    expect((await req('PUT', '/api/v1/auth/work-context', admin, { mode: 'COMPANY' })).status).toBe(200);

    await prisma.withTenant(companyAlpha, async (tx) => {
      const subject = await tx.feeSubject.findFirstOrThrow({ where: { tradeDirection: 'RECEIVABLE' } });
      feeSubjectId = subject.id;
      const member = await tx.companyMember.findFirstOrThrow({ where: { id: DEMO_IDS.memberAlphaAdmin } });
      adminDisplayName = member.displayName;
    });
  });

  afterAll(async () => {
    try {
      await prisma.withTenant(companyAlpha, async (tx) => {
        if (createdBillIds.length > 0) {
          await tx.financeCollectionRecord.deleteMany({ where: { billId: { in: createdBillIds } } });
        }
        await tx.companyMember.deleteMany({ where: { userId: { in: createdUserIds } } });
        await tx.userAccount.deleteMany({ where: { id: { in: createdUserIds } } });
        await tx.positionRole.deleteMany({ where: { id: { in: createdRoleIds } } });
      });
    } finally {
      await app.close();
    }
  });

  it('保存一条备注后默认列表只展示最新一条，登记人与登记时间为当前用户和当天', async () => {
    const billId = await createBill(`${runTag} 最新一条`);
    const created = await createRecord(admin, billId, '测试-勿用 第一次催收');
    expect(created.status).toBe(201);
    const record = created.json.data as CollectionRecord;
    expect(record.remark).toBe('测试-勿用 第一次催收');
    expect(record.registeredByMemberId).toBe(DEMO_IDS.memberAlphaAdmin);
    expect(record.registeredByName).toBe(adminDisplayName);
    expect(record.registeredAt).toBe(new Date().toISOString().slice(0, 10));

    const latest = await listRecords(admin, billId);
    expect(latest.status).toBe(200);
    expect(latest.json.data.total).toBe(1);
    expect(latest.json.data.items).toHaveLength(1);
    expect(latest.json.data.items[0]).toMatchObject({
      id: record.id,
      remark: '测试-勿用 第一次催收',
      registeredByMemberId: DEMO_IDS.memberAlphaAdmin,
      registeredByName: adminDisplayName,
      registeredAt: new Date().toISOString().slice(0, 10),
    });
  });

  it('再保存第二条后列表展示第二条，全部列表与账单详情都能看到两条', async () => {
    const billId = await createBill(`${runTag} 两条`);
    const first = await createRecord(admin, billId, '测试-勿用 第一条');
    expect(first.status).toBe(201);
    const second = await createRecord(admin, billId, '测试-勿用 第二条');
    expect(second.status).toBe(201);

    const latest = await listRecords(admin, billId);
    expect(latest.status).toBe(200);
    expect(latest.json.data.total).toBe(2);
    expect(latest.json.data.items).toHaveLength(1);
    expect(latest.json.data.items[0]).toMatchObject({ id: second.json.data.id, remark: '测试-勿用 第二条' });

    const all = await listRecords(admin, billId, true);
    expect(all.status).toBe(200);
    expect(all.json.data.total).toBe(2);
    expect(all.json.data.items).toHaveLength(2);
    expect(all.json.data.items.map((record: CollectionRecord) => record.remark)).toEqual([
      '测试-勿用 第二条',
      '测试-勿用 第一条',
    ]);

    const detail = await req('GET', `/api/v1/finance/bills/${billId}`, admin);
    expect(detail.status).toBe(200);
    expect(detail.json.data.collectionRecords).toHaveLength(2);
    expect(detail.json.data.collectionRecords.map((record: CollectionRecord) => record.remark)).toEqual([
      '测试-勿用 第二条',
      '测试-勿用 第一条',
    ]);
  });

  it('备注 200 字可保存，超过 200 字返回 400 且不落库', async () => {
    const billId = await createBill(`${runTag} 字数`);
    const max = '测'.repeat(200);
    const ok = await createRecord(admin, billId, max);
    expect(ok.status).toBe(201);
    expect(ok.json.data.remark).toBe(max);

    const tooLong = await createRecord(admin, billId, '测'.repeat(201));
    expect(tooLong.status).toBe(400);
    expect(tooLong.json.error.message).toContain('备注不能超过 200 字');

    const all = await listRecords(admin, billId, true);
    expect(all.json.data.total).toBe(1);
  });

  it('未登录不能读写，无权限不能读写，仅有查看权限可以读取与删除但不能新增', async () => {
    const billId = await createBill(`${runTag} 权限`);
    const record = await createRecord(admin, billId, '测试-勿用 权限记录');
    expect(record.status).toBe(201);

    expect((await listRecords('', billId)).status).toBe(401);
    expect((await createRecord('', billId, '测试-勿用 匿名')).status).toBe(401);
    expect(
      (await req('DELETE', `/api/v1/finance/bills/${billId}/collection-records/${record.json.data.id}`)).status,
    ).toBe(401);

    const denied = await mint('无权限', 'STORE', []);
    expect((await listRecords(denied, billId)).status).toBe(403);
    expect((await createRecord(denied, billId, '测试-勿用 拒绝')).status).toBe(403);
    expect(
      (await req('DELETE', `/api/v1/finance/bills/${billId}/collection-records/${record.json.data.id}`, denied))
        .status,
    ).toBe(403);

    const viewer = await mint('仅查看', 'STORE', [AUTH_CODES.FINANCE_BILL_VIEW]);
    expect((await listRecords(viewer, billId)).status).toBe(200);
    expect((await createRecord(viewer, billId, '测试-勿用 仅查看写入')).status).toBe(403);
    const removed = await req(
      'DELETE',
      `/api/v1/finance/bills/${billId}/collection-records/${record.json.data.id}`,
      viewer,
    );
    expect(removed.status).toBe(200);
    expect(removed.json.data).toEqual({ id: record.json.data.id, deleted: true });
    expect((await listRecords(viewer, billId)).json.data.total).toBe(0);
  });

  it('跨公司与跨店面读写删除均返回 404，不泄露别家数据', async () => {
    const billId = await createBill(`${runTag} 范围`);
    const record = await createRecord(admin, billId, '测试-勿用 范围记录');
    expect(record.status).toBe(201);

    expect((await listRecords(beta, billId)).status).toBe(404);
    expect((await createRecord(beta, billId, '测试-勿用 跨公司写入')).status).toBe(404);
    expect(
      (await req('DELETE', `/api/v1/finance/bills/${billId}/collection-records/${record.json.data.id}`, beta))
        .status,
    ).toBe(404);

    const storeScoped = await mint('本店范围', 'STORE', [AUTH_CODES.FINANCE_BILL_VIEW, AUTH_CODES.FINANCE_BILL_CREATE]);
    const otherStoreBillId = await createBill(`${runTag} 他店`, storeXuhui);
    const otherStoreRecord = await createRecord(admin, otherStoreBillId, '测试-勿用 他店记录');
    expect(otherStoreRecord.status).toBe(201);

    expect((await listRecords(storeScoped, otherStoreBillId)).status).toBe(404);
    expect((await createRecord(storeScoped, otherStoreBillId, '测试-勿用 他店写入')).status).toBe(404);
    expect(
      (
        await req(
          'DELETE',
          `/api/v1/finance/bills/${otherStoreBillId}/collection-records/${otherStoreRecord.json.data.id}`,
          storeScoped,
        )
      ).status,
    ).toBe(404);
  });

  it('删除只作用于当前账单的记录，他账单记录返回 404', async () => {
    const billId = await createBill(`${runTag} 删除归属`);
    const otherBillId = await createBill(`${runTag} 另一账单`);
    const record = await createRecord(admin, billId, '测试-勿用 归属记录');
    expect(record.status).toBe(201);
    const otherRecord = await createRecord(admin, otherBillId, '测试-勿用 另一条');
    expect(otherRecord.status).toBe(201);

    const wrongBill = await req(
      'DELETE',
      `/api/v1/finance/bills/${otherBillId}/collection-records/${record.json.data.id}`,
      admin,
    );
    expect(wrongBill.status).toBe(404);
    expect((await listRecords(admin, billId, true)).json.data.total).toBe(1);

    const removed = await req(
      'DELETE',
      `/api/v1/finance/bills/${billId}/collection-records/${record.json.data.id}`,
      admin,
    );
    expect(removed.status).toBe(200);
    expect((await listRecords(admin, billId, true)).json.data.total).toBe(0);
    expect((await listRecords(admin, otherBillId, true)).json.data.total).toBe(1);
  });
});

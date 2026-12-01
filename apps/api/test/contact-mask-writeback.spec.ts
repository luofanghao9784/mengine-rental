import 'reflect-metadata';
import path from 'node:path';
import { randomInt, randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { decryptPii } from '@mengine/domain-rules';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

describe('编辑时禁止用含掩码字符的资料覆盖真值', () => {
  const name = '王 小明';
  const bankMasks = ['**** **** **** 1234', '****  **** **** 1234', '************1234'];
  const nameMasks = [...bankMasks, '王* *', '13 ****0000', '王*明'];
  const phoneMasks = ['138****0000', '+86138****0000', '138***0000', '1381234*0000'];
  const companyId = DEMO_IDS.companyAlpha;
  const storeId = DEMO_IDS.storePudong;
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  let headers: { authorization: string };

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(TenantPrismaService);
    const login = await app.inject({
      method: 'POST', url: '/api/v1/auth/login',
      payload: { account: 'admin@demo.local', password: process.env.E2E_SEED_PASSWORD, companyId },
    });
    expect(login.statusCode, login.body).toBe(200);
    headers = { authorization: `Bearer ${login.json().data.tokens.accessToken}` };
  });

  afterAll(async () => {
    await app?.close();
  });

  async function create(url: string, payload: Record<string, unknown>): Promise<string> {
    const response = await app.inject({ method: 'POST', url, headers, payload });
    expect(response.statusCode, response.body).toBe(201);
    return response.json().data.id;
  }

  async function expectMasksRejected<T>(
    method: 'PATCH' | 'PUT',
    url: string,
    field: string,
    masks: string[],
    readStored: () => Promise<T>,
    otherChanges: Record<string, string> = {},
  ) {
    const before = await readStored();
    for (const mask of masks) {
      const response = await app.inject({ method, url, headers, payload: { ...otherChanges, [field]: mask } });
      expect(response.statusCode, `${method} ${field}=${mask}: ${response.body}`).toBe(400);
      expect(response.json().error).toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringContaining('脱敏') });
      expect(await readStored()).toStrictEqual(before);
    }
  }

  it('客源保留原姓氏、电话密文、哈希、去重键和掩码', async () => {
    const url = '/api/v1/crm/reserve-customers';
    const phone = `139${randomInt(10000000, 100000000)}`;
    const id = await create(url, { storeId, clientSurname: name, phone });
    try {
      const read = () => prisma.withTenant(companyId, (tx) => tx.reserveCustomer.findUniqueOrThrow({
        where: { id },
        select: { clientSurname: true, phoneEncrypted: true, phoneHash: true, phoneDedupeKey: true, phoneMasked: true },
      }));
      const original = await read();
      expect(original.clientSurname).toBe(name);
      expect(decryptPii(original.phoneEncrypted!)).toBe(phone);
      await expectMasksRejected('PATCH', `${url}/${id}`, 'clientSurname', nameMasks, read);
      await expectMasksRejected('PATCH', `${url}/${id}`, 'phone', phoneMasks, read);
    } finally {
      await prisma.withTenant(companyId, (tx) => tx.reserveCustomer.delete({ where: { id } }));
    }
  });

  it('业主保留原姓氏、电话密文和掩码', async () => {
    const url = '/api/v1/crm/reserve-housings';
    const ownerPhone = '13812340000';
    const id = await create(url, {
      storeId, businessType: 'WHOLE', propertyAddress: `测试-勿用 ${randomUUID()}`, ownerSurname: name, ownerPhone,
    });
    try {
      const read = () => prisma.withTenant(companyId, (tx) => tx.reserveHousing.findUniqueOrThrow({
        where: { id }, select: { ownerSurname: true, ownerPhoneEncrypted: true, ownerPhoneMasked: true },
      }));
      const original = await read();
      expect(original.ownerSurname).toBe(name);
      expect(decryptPii(original.ownerPhoneEncrypted!)).toBe(ownerPhone);
      await expectMasksRejected('PATCH', `${url}/${id}`, 'ownerSurname', nameMasks, read);
      await expectMasksRejected('PATCH', `${url}/${id}`, 'ownerPhone', phoneMasks, read);
    } finally {
      await prisma.withTenant(companyId, (tx) => tx.reserveHousing.delete({ where: { id } }));
    }
  });

  it('供应商和工人 PATCH / PUT 保留姓名、电话三列及收款账号密文和掩码', async () => {
    const account = '6222000000001234';
    const supplierId = await create('/api/v1/suppliers', {
      supplierName: `测试-勿用 ${randomUUID()}`, contactName: name, contactPhone: '13812340000', settlementAccount: account,
    });
    const url = `/api/v1/suppliers/${supplierId}`;
    try {
      const workerName = '张 小明';
      const id = await create(`${url}/workers`, { supplierId, workerName, workerPhone: '13856780000' });
      const read = () => prisma.withTenant(companyId, (tx) => tx.supplier.findUniqueOrThrow({
        where: { id: supplierId },
        select: {
          contactName: true, contactPhoneEncrypted: true, contactPhoneHash: true, contactPhoneMasked: true,
          settlementAccountEncrypted: true, settlementAccountMasked: true,
          workers: { where: { id }, select: { workerName: true, phoneEncrypted: true, phoneHash: true, phoneMasked: true } },
        },
      }));
      const original = await read();
      expect(original.contactName).toBe(name);
      expect(original.workers[0].workerName).toBe(workerName);
      expect(decryptPii(original.contactPhoneEncrypted!)).toBe('13812340000');
      expect(decryptPii(original.workers[0].phoneEncrypted)).toBe('13856780000');
      expect(decryptPii(original.settlementAccountEncrypted!)).toBe(account);
      expect(original.settlementAccountMasked).toBe('**** **** **** 1234');
      for (const method of ['PATCH', 'PUT'] as const) {
        await expectMasksRejected(method, url, 'contactName', nameMasks, read);
        await expectMasksRejected(method, url, 'contactPhone', phoneMasks, read);
        await expectMasksRejected(method, url, 'settlementAccount', [...bankMasks, '622200*01234', '6222●1234'], read, {
          contactName: '李明', contactPhone: '13887650000',
        });
        await expectMasksRejected(method, `${url}/workers/${id}`, 'workerName', nameMasks, read);
        await expectMasksRejected(method, `${url}/workers/${id}`, 'workerPhone', phoneMasks, read);
      }
    } finally {
      await prisma.withTenant(companyId, async (tx) => {
        await tx.supplierWorker.deleteMany({ where: { supplierId } });
        await tx.supplier.delete({ where: { id: supplierId } });
      });
    }
  });

  it('员工保留成员显示名、账号姓名和电话三列', async () => {
    const url = '/api/v1/rbac/employees';
    const phone = `139${randomInt(10000000, 100000000)}`;
    const id = await create(url, { storeId, positionId: DEMO_IDS.posAlphaStoreMgr, phone, realName: name });
    try {
      const read = () => prisma.withTenant(companyId, (tx) => tx.companyMember.findUniqueOrThrow({
        where: { id },
        select: { displayName: true, user: { select: { realName: true, phoneEncrypted: true, phoneHash: true, phoneMasked: true } } },
      }));
      const original = await read();
      expect(original.displayName).toBe(name);
      expect(original.user.realName).toBe(name);
      expect(decryptPii(original.user.phoneEncrypted)).toBe(phone);
      await expectMasksRejected('PATCH', `${url}/${id}`, 'realName', nameMasks, read);
      await expectMasksRejected('PATCH', `${url}/${id}`, 'phone', phoneMasks, read);
    } finally {
      const member = await prisma.withTenant(companyId, (tx) => tx.companyMember.delete({ where: { id } }));
      await prisma.runtime.userAccount.delete({ where: { id: member.userId } });
    }
  });
});

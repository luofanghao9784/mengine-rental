import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EMPTY_CONTACT_DISPLAY } from '@mengine/contracts';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { decryptPii } from '@mengine/domain-rules';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

describe('供应商详情的空账号占位不能写回真实资料', () => {
  const url = '/api/v1/suppliers';
  const companyId = DEMO_IDS.companyAlpha;
  const account = '6222000000001234';
  const createdIds: string[] = [];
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
    try {
      if (createdIds.length) {
        await prisma.withTenant(companyId, (tx) => tx.supplier.deleteMany({ where: { id: { in: createdIds } } }));
      }
    } finally {
      await app?.close();
    }
  });

  async function createSupplier(settlementAccount?: string): Promise<string> {
    const response = await app.inject({
      method: 'POST', url, headers,
      payload: {
        supplierName: `测试-勿用 ${randomUUID()}`, contactName: '阿依古丽·买买提', contactPhone: '13812340000', settlementAccount,
      },
    });
    expect(response.statusCode, response.body).toBe(201);
    const id = response.json().data.id;
    createdIds.push(id);
    return id;
  }

  it('从供应商甲复制空账号回显，向乙提交返回 400，整笔编辑保留原值', async () => {
    const source = await createSupplier();
    const detail = await app.inject({ method: 'GET', url: `${url}/${source}`, headers });
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json().data.settlementAccountMasked).toBeNull();
    const copied = detail.json().data.settlementAccountMasked || EMPTY_CONTACT_DISPLAY;
    expect(copied).toBe('—');

    const id = await createSupplier(account);
    const read = () => prisma.withTenant(companyId, (tx) => tx.supplier.findUniqueOrThrow({
      where: { id },
      select: {
        contactName: true, contactPhoneEncrypted: true, contactPhoneHash: true, contactPhoneMasked: true,
        settlementAccountEncrypted: true, settlementAccountMasked: true,
      },
    }));
    const before = await read();
    expect(decryptPii(before.settlementAccountEncrypted!)).toBe(account);
    expect(before.settlementAccountMasked).toBe('**** **** **** 1234');
    expect(before.contactName).toBe('阿依古丽·买买提');
    expect(decryptPii(before.contactPhoneEncrypted!)).toBe('13812340000');

    for (const method of ['PATCH', 'PUT'] as const) {
      for (const payload of [
        { settlementAccount: copied, contactName: '王 小明', contactPhone: '13912340000' },
        { settlementAccount: ` ${copied} ` },
        { contactName: copied },
        { contactPhone: copied },
        { contactPhone: `\u200b \u007f${copied}\u0085\u200b` },
      ]) {
        const result = await app.inject({ method, url: `${url}/${id}`, headers, payload });
        expect(result.statusCode, result.body).toBe(400);
        expect(result.json().error.code).toBe('VALIDATION_ERROR');
        expect(await read()).toStrictEqual(before);
      }
    }

    for (const payload of [{ remark: '只改备注' }, { settlementAccount: '' }]) {
      const result = await app.inject({ method: 'PATCH', url: `${url}/${id}`, headers, payload });
      expect(result.statusCode, result.body).toBe(200);
      expect(await read()).toStrictEqual(before);
    }
  });
});

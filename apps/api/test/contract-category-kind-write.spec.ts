import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
const companyId = DEMO_IDS.companyAlpha;
const empty = { contractCategory: null, contractKind: null };
const classified = { contractCategory: 'THREE_PARTY', contractKind: 'NON_LEASE' } as const;
const housingIds: string[] = [];
let app: NestFastifyApplication;
let db: TenantPrismaService;
let token: string;
let templateId: string;

async function post(url: string, payload: Record<string, unknown>, status = 201) {
  const res = await app.inject({
    method: 'POST', url: `/api/v1/${url}`, payload: JSON.stringify(payload),
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });
  expect(res.statusCode, url).toBe(status);
  return res.json().data;
}

const phone = () => `138${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}`;
async function housing(endpoint = 'housings', extra: Record<string, unknown> = {}) {
  const code = `测试-勿用-201-${randomUUID().slice(0, 8)}`;
  const result = await post(endpoint, {
    storeId: DEMO_IDS.storePudong, communityId: DEMO_IDS.communityAlpha1, businessType: 'WHOLE',
    doorNumber: code, houseCode: code, roomCount: 1, defaultPricingAmount: '1000.00', ...extra,
  });
  housingIds.push(result.id);
  return result;
}
function stored(id: string) {
  return db.withTenant(companyId, (tx) => tx.contractTreaty.findUniqueOrThrow({
    where: { id }, select: { contractKind: true, contractCategory: true },
  }));
}
function contractsIn(housingId: string) {
  return db.withTenant(companyId, (tx) => tx.contractTreaty.count({ where: { housingId } }));
}

async function register(contractType: 'PAPER_ARCHIVE' | 'STANDARD_ELECTRONIC') {
  const source = await housing();
  const result = await post('contracts/register-tenant', {
    housingId: source.id, roomId: source.rooms[0].id, businessType: 'WHOLE', contractType,
    name: '测试-勿用 分类租客', phone: phone(), tenantNature: 'PERSONAL', paymentMethod: 1,
    leaseStarttime: '2026-01-01', leaseEndtime: '2026-12-31', leasePrice: '1000.00', depositMoney: '0.00',
    ...(contractType === 'STANDARD_ELECTRONIC' ? { templateId } : {}), ...classified,
  });
  expect(result).toMatchObject({ ...empty, contractType });
  expect(await stored(result.id)).toEqual(empty);
  return result;
}
async function signedParent(withClassification: boolean) {
  const parent = await register('STANDARD_ELECTRONIC');
  if (withClassification) {
    await db.withTenant(companyId, (tx) => tx.contractTreaty.update({ where: { id: parent.id }, data: classified }));
  }
  const signed = await post(`contracts/${parent.id}/sign`, {
    signMode: 'PAPER_UPLOAD', paperFileUrls: ['https://example.com/测试-勿用.pdf'],
  }, 200);
  expect(signed).toMatchObject({ id: parent.id, ...(withClassification ? classified : empty) });
  return signed;
}

beforeAll(async () => {
  app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  db = app.get(TenantPrismaService);
  const login = await post('auth/login', { account: 'admin@demo.local', password: process.env.E2E_SEED_PASSWORD, companyId }, 200);
  token = login.tokens.accessToken;
  const template = await db.withTenant(companyId, (tx) => tx.contractTemplate.create({ data: {
    companyId, templateName: '测试-勿用 分类电子模板', businessType: 'WHOLE', rentType: 'TENANT_RECEIVABLE',
    contractType: 'STANDARD_ELECTRONIC', subjectCount: 3, contractKind: 'NON_STANDARD',
  } }));
  templateId = template.id;
});

afterAll(async () => {
  try {
    if (!db) return;
    await db.withTenant(companyId, async (tx) => {
      const housingId = { in: housingIds };
      const contracts = await tx.contractTreaty.findMany({ where: { housingId }, select: { id: true } });
      const contractId = { in: contracts.map(({ id }) => id) };
      await tx.approvalInstance.deleteMany({ where: { bizEntityType: 'ContractTreaty', bizEntityId: contractId } });
      await tx.domainOutboxEvent.deleteMany({ where: { OR: [
        { aggregateType: 'ContractTreaty', aggregateId: contractId }, { aggregateType: 'Housing', aggregateId: housingId },
      ] } });
      await tx.financeBill.deleteMany({ where: { contractId } });
      await tx.contractTreaty.deleteMany({ where: { housingId } });
      await tx.room.deleteMany({ where: { housingId } });
      await tx.housing.deleteMany({ where: { id: housingId } });
      const quota = { bizRefType: 'Housing', bizRefId: housingId, delta: { lt: 0 } };
      const debits = await tx.tenantQuotaTransaction.groupBy({ by: ['ledgerId'], where: quota, _sum: { delta: true } });
      for (const { ledgerId, _sum } of debits) {
        await tx.tenantQuotaLedger.update({ where: { id: ledgerId }, data: { usedAmount: { decrement: -_sum.delta! } } });
      }
      await tx.tenantQuotaTransaction.deleteMany({ where: quota });
      if (templateId) await tx.contractTemplate.delete({ where: { id: templateId } });
    });
  } finally {
    await app?.close();
  }
});

describe('合同类别、种类写入', () => {
  it.each(['TENANT_RECEIVABLE', 'LANDLORD_PAYABLE'])('正常建约旧请求 %s 不需要分类', async (rentType) => {
    const room = await housing();
    const result = await post('contracts', {
      housingId: room.id, roomId: room.rooms[0].id, businessType: 'WHOLE', rentType,
      counterpartyName: '测试-勿用 签约人', counterpartyPhone: phone(),
      contractStart: '2026-01-01', contractEnd: '2026-12-31',
      rentPrice: '1000.00', depositMoney: '0.00', paymentMethodCode: 'monthly',
    });
    expect(result).toMatchObject(empty);
    expect(await stored(result.id)).toEqual(empty);
  });

  it.each(['PAPER_ARCHIVE', 'STANDARD_ELECTRONIC'] as const)('登记租客 %s 忽略额外分类', async (type) => {
    await register(type);
  });

  const landlord = {
    trustType: 'LEASED_FROM_LANDLORD', landlordName: '测试-勿用 分类房东', landlordNature: 'PERSONAL',
    hostingStartTime: '2026-01-01', hostingEndTime: '2027-12-31', joePrice: '1000.00', depositMoney: '0.00',
    paymentMethod: 1,
  };
  it.each(['housings', 'housings/register'])('房东登记 %s 建约不推算分类', async (endpoint) => {
    const result = await housing(endpoint, { ...landlord, landlordPhone: phone(), ...classified });
    expect(await stored(result.landlordContractId)).toEqual(empty);
  });

  it('集中式仅存项目或预览不建约，继续登记只建一份双 NULL 合同', async () => {
    const project = await housing('housings/register-project', {
      ...landlord, businessType: 'CENTRALIZED', landlordPhone: phone(),
    });
    const url = `housings/${project.id}/complete-centralized-registration`;
    const body = { roomTypes: [{ roomTypeName: '测试-勿用 单间', roomNumbers: ['201'], pricingAmount: '1000.00' }] };
    await post(`${url}/preview`, body, 200);
    expect(await contractsIn(project.id)).toBe(0);
    const completed = await post(url, body);
    expect(await stored(completed.landlordContractId)).toEqual(empty);
    expect((await post(url, body)).idempotent).toBe(true);
    expect(await contractsIn(project.id)).toBe(1);
  });

  describe.each([true, false])('原合同有分类：%s', (hasClassification) => {
    const original = hasClassification ? classified : empty;
    it.each(['renew', 'RE_SIGN', 'ORIGINAL_TERMS', 'sublease'])('%s 新单双 NULL，原单保留', async (action) => {
      const parent = await signedParent(hasClassification);
      const base = `contracts/${parent.id}`;
      const common = { version: parent.version, ...classified };
      let child;
      if (action === 'renew') {
        child = await post(`${base}/renew`, { ...common, newContractEnd: '2027-02-28', newRentPrice: '1000.00' });
      } else if (action === 'sublease') {
        child = await post(`${base}/sublease`, {
          ...common, subleaseDate: '2026-11-01', newTenantName: '测试-勿用 转租人', newTenantPhone: phone(),
        }, 200);
      } else {
        const target = await housing();
        child = await post(`${base}/exchange`, {
          ...common, mode: action, targetRoomId: target.rooms[0].id, exchangeDate: '2026-11-01',
          newRentPrice: '1000.00', newDepositMoney: '0.00',
        }, 200);
      }
      expect(child.id).not.toBe(parent.id);
      expect(child).toMatchObject(empty);
      expect(await stored(child.id)).toEqual(empty);
      expect(await stored(parent.id)).toEqual(original);
    });
  });

  it('仅标记转租、资料不全走标记分支、延期均不增行或重算分类', async () => {
    const parent = await signedParent(true);
    const url = `contracts/${parent.id}`;
    for (const extra of [{ markOnly: true, newTenantName: '测试-勿用 标记', newTenantPhone: phone() }, {}]) {
      const marked = await post(`${url}/sublease`, { subleaseDate: '2026-11-01', version: parent.version, ...extra }, 200);
      expect(marked).toMatchObject({ id: parent.id, ...classified });
      expect(await contractsIn(parent.housingId)).toBe(1);
    }
    const extended = await post(`${url}/extend`, { version: parent.version, newContractEnd: '2027-01-31', extendRentPrice: '1000.00' }, 200);
    expect(extended).toMatchObject({ id: parent.id, ...classified });
    expect(await stored(parent.id)).toEqual(classified);
    expect(await contractsIn(parent.housingId)).toBe(1);
  });
});

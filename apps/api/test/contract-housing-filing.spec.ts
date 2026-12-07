import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AUTH_CODES } from '@mengine/contracts';
import { hashPassword } from '@mengine/domain-rules';
import { createMigratorPrismaClient, Prisma } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const companyId = DEMO_IDS.companyAlpha;
const url = (contractId: string) => `/api/v1/contracts/${contractId}/housing-filing`;
const seedPassword = process.env.E2E_SEED_PASSWORD ?? 'DemoPass123!';
const flagKey = 'CONTRACT_HOUSING_FILING';

let app: NestFastifyApplication;
let db: TenantPrismaService;
let adminToken = '';
const createdHousingIds: string[] = [];
const createdContractIds: string[] = [];
const createdPositionIds: string[] = [];
const createdUserIds: string[] = [];
const createdMemberIds: string[] = [];
let seq = 0;

async function req(
  method: 'GET' | 'PATCH' | 'POST' | 'PUT',
  target: string,
  opts?: { token?: string; body?: unknown },
) {
  const res = await app.inject({
    method,
    url: target,
    headers: {
      ...(opts?.token ? { authorization: `Bearer ${opts.token}` } : {}),
      ...(opts?.body ? { 'content-type': 'application/json' } : {}),
      'idempotency-key': randomUUID(),
    },
    payload: opts?.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.statusCode, headers: res.headers, body: res.body ? JSON.parse(res.body) : null };
}

async function setFlag(valueType: string, flagValue: string) {
  await db.withTenant(companyId, (tx) =>
    tx.companyFeatureFlag.upsert({
      where: { companyId_flagKey: { companyId, flagKey } },
      create: { companyId, flagKey, valueType, flagValue },
      update: { valueType, flagValue },
    }),
  );
}

async function clearFlag() {
  await db.withTenant(companyId, (tx) => tx.companyFeatureFlag.deleteMany({ where: { companyId, flagKey } }));
}

async function createHousingWithRoom() {
  const code = `测试-勿用-298-${randomUUID().slice(0, 8)}`;
  const res = await req('POST', '/api/v1/housings', {
    token: adminToken,
    body: {
      storeId: DEMO_IDS.storePudong,
      communityId: DEMO_IDS.communityAlpha1,
      businessType: 'WHOLE',
      doorNumber: code,
      houseCode: code,
      roomCount: 1,
      defaultPricingAmount: '1000.00',
    },
  });
  expect(res.status, '建示范房源').toBe(201);
  createdHousingIds.push(res.body.data.id);
  return { housingId: res.body.data.id as string, roomId: res.body.data.rooms[0].id as string };
}

async function registerContract(input: { housingId: string; roomId: string | null }) {
  const res = await req('POST', '/api/v1/contracts/register-tenant', {
    token: adminToken,
    body: {
      housingId: input.housingId,
      ...(input.roomId ? { roomId: input.roomId } : {}),
      businessType: 'WHOLE',
      contractType: 'PAPER_ARCHIVE',
      name: '测试-勿用 备案租客',
      phone: `138${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}`,
      tenantNature: 'PERSONAL',
      paymentMethod: 1,
      leaseStarttime: '2026-01-01',
      leaseEndtime: '2026-12-31',
      leasePrice: '1000.00',
      depositMoney: '0.00',
    },
  });
  expect(res.status, '登记租客合同').toBe(201);
  createdContractIds.push(res.body.data.id);
  return res.body.data.id as string;
}

async function signContract(contractId: string) {
  const res = await req('POST', `/api/v1/contracts/${contractId}/sign`, {
    token: adminToken,
    body: { signMode: 'PAPER_UPLOAD', paperFileUrls: ['https://example.com/测试-勿用-298.pdf'] },
  });
  expect(res.status, `真签：${JSON.stringify(res.body)}`).toBe(200);
  return res.body.data;
}

function readFilingOnSign(contractId: string) {
  return db.withTenant(companyId, async (tx) => ({
    filing: await tx.contractHousingFiling.findUnique({
      where: { companyId_contractId: { companyId, contractId } },
    }),
    eventCount: await tx.contractHousingFilingEvent.count({ where: { contractId } }),
  }));
}

async function withSignAuditGates(gates: { tenantsBefore: boolean; tenantsAfter: boolean }, run: () => Promise<void>) {
  const where = { companyId_scopeType_scopeId_ruleDomain_ruleKey: {
    companyId, scopeType: 'COMPANY', scopeId: companyId, ruleDomain: 'AUDIT_GATE', ruleKey: 'contract_gates',
  } } satisfies Prisma.BusinessRuleConfigWhereUniqueInput;
  const previous = await db.withTenant(companyId, (tx) => tx.businessRuleConfig.findUniqueOrThrow({ where }));
  const update = (rulePayload: Prisma.InputJsonValue | typeof Prisma.JsonNull) => db.withTenant(companyId,
    (tx) => tx.businessRuleConfig.update({ where, data: { rulePayload } }));
  await update({ ...gates, housingBefore: false, housingAfter: false });
  try {
    await run();
  } finally {
    await update(previous.rulePayload ?? Prisma.JsonNull);
  }
}

async function seedFiling(contractId: string) {
  await db.withTenant(companyId, (tx) => tx.contractHousingFiling.create({ data: { companyId, contractId } }));
}

async function mintStaff(input: {
  label: string;
  authCodes: string[];
  visibleStoreIds: string[];
  storeId?: string;
  dataRange?: 'STORE' | 'SELF';
  primaryScopeMode?: 'ALL' | 'SELF_RELATED';
}): Promise<string> {
  seq += 1;
  const catalog = await db.runtime.platformPermissionCatalog.findMany({
    where: { authCode: { in: input.authCodes } },
    select: { id: true, authCode: true },
  });
  const permissionIds = new Map(catalog.map((row) => [row.authCode, row.id]));
  const position = await db.withTenant(companyId, (tx) =>
    tx.positionRole.create({
      data: {
        company: { connect: { id: companyId } },
        roleCode: `HF-${input.label}-${seq}`.slice(0, 64),
        roleName: `测试-勿用 备案${input.label}`,
        dataRange: input.dataRange ?? 'STORE',
        permissions: {
          create: input.authCodes.map((authCode) => ({
            company: { connect: { id: companyId } },
            permission: { connect: { id: permissionIds.get(authCode) as string } },
            authCode,
          })),
        },
        visibleRangePolicy: {
          create: {
            company: { connect: { id: companyId } },
            canSeeStoreIds: input.visibleStoreIds,
            primaryScopeMode: input.primaryScopeMode ?? 'ALL',
          },
        },
      },
      select: { id: true },
    }),
  );
  createdPositionIds.push(position.id);
  const userId = randomUUID();
  const memberId = randomUUID();
  createdUserIds.push(userId);
  createdMemberIds.push(memberId);
  const username = `hf.${input.label.toLowerCase()}.${seq}@demo.local`;
  await db.runtime.userAccount.create({
    data: {
      id: userId,
      username,
      realName: `测试-勿用 备案${input.label}`,
      phoneEncrypted: `enc-${userId}`,
      phoneHash: `ph-${userId}`,
      phoneMasked: '138****0000',
      passwordHash: hashPassword(seedPassword),
      status: 'ACTIVE',
    },
  });
  await db.withTenant(companyId, (tx) =>
    tx.companyMember.create({
      data: {
        id: memberId,
        company: { connect: { id: companyId } },
        user: { connect: { id: userId } },
        displayName: `测试-勿用 备案${input.label}`,
        userNumber: `HF${seq}${Date.now().toString().slice(-6)}`.slice(0, 20),
        store: { connect: { id: input.storeId ?? DEMO_IDS.storePudong } },
        position: { connect: { id: position.id } },
        employmentStatus: 'ACTIVE',
      },
    }),
  );
  const login = await req('POST', '/api/v1/auth/login', {
    body: { account: username, password: seedPassword, companyId },
  });
  expect(login.status, `登录 ${input.label}`).toBe(200);
  return login.body.data.tokens.accessToken as string;
}

beforeAll(async () => {
  app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  db = app.get(TenantPrismaService);
  const login = await req('POST', '/api/v1/auth/login', {
    body: { account: 'admin@demo.local', password: seedPassword, companyId },
  });
  expect(login.status).toBe(200);
  adminToken = login.body.data.tokens.accessToken;
});

afterAll(async () => {
  try {
    if (!db) return;
    await db.withTenant(companyId, async (tx) => {
      await tx.contractHousingFilingEvent.deleteMany({ where: { contractId: { in: createdContractIds } } });
      await tx.contractHousingFiling.deleteMany({ where: { contractId: { in: createdContractIds } } });
      await tx.financeBill.deleteMany({ where: { contractId: { in: createdContractIds } } });
      await tx.approvalInstance.deleteMany({ where: { bizEntityId: { in: createdContractIds } } });
      await tx.contractTreaty.deleteMany({ where: { id: { in: createdContractIds } } });
      await tx.room.deleteMany({ where: { housingId: { in: createdHousingIds } } });
      await tx.housing.deleteMany({ where: { id: { in: createdHousingIds } } });
      await tx.companyFeatureFlag.deleteMany({ where: { companyId, flagKey } });
      await tx.companyMember.deleteMany({ where: { id: { in: createdMemberIds } } });
      await tx.positionRole.deleteMany({ where: { id: { in: createdPositionIds } } });
    });
    await db.runtime.userAccount.deleteMany({ where: { id: { in: createdUserIds } } });
  } finally {
    await app?.close();
  }
});

describe('住建备案窄接口（真实路由 + 权限）', () => {
  it('流水按最近优先分页，同刻按 ID 排序，不从其他合同接续', async () => {
    const { housingId, roomId } = await createHousingWithRoom();
    const contractId = await registerContract({ housingId, roomId });
    const otherHouse = await createHousingWithRoom();
    const otherId = await registerContract(otherHouse);
    await setFlag('BOOLEAN', 'ON');
    await seedFiling(contractId);
    await seedFiling(otherId);
    const ids = ['001', '002', '003', '004'].map((suffix) => `1f14fc24-600e-47e4-8b6b-450e627f3${suffix}`);
    await db.withTenant(companyId, (tx) => tx.contractHousingFilingEvent.createMany({
      data: ids.map((id, index) => ({
        id, companyId, contractId: index === 3 ? otherId : contractId,
        fromStatus: 'PENDING_ENTRY', toStatus: 'ENTERED', acceptedOn: new Date('2026-12-01'),
        occurredAt: new Date(index === 0 ? '2026-12-01T15:30Z' : '2026-12-01T16:30Z'),
      })),
    }));
    const first = await req('GET', `${url(contractId)}?pageSize=2`, { token: adminToken });
    expect(first.status).toBe(200);
    expect(first.body.data.events.map(({ id }: { id: string }) => id)).toEqual([ids[2], ids[1]]);
    expect(first.body.data.hasMore).toBe(true);
    expect(first.body.data.nextCursor).toBe(ids[1]);
    const older = await req('GET', `${url(contractId)}?pageSize=2&cursor=${first.body.data.nextCursor}`, { token: adminToken });
    expect(older.status).toBe(200);
    expect(older.body.data.events.map(({ id }: { id: string }) => id)).toEqual([ids[0]]);
    expect(older.body.data.hasMore).toBe(false);
    expect(older.body.data.nextCursor).toBeNull();
    const foreignCursor = await req('GET', `${url(contractId)}?pageSize=2&cursor=${ids[3]}`, { token: adminToken });
    expect(foreignCursor.status).toBe(200);
    expect(foreignCursor.body.data.events).toEqual([]);
    expect(foreignCursor.body.data.nextCursor).toBeNull();
  });

  it('企业管理员只可变更本企业的备案开关，不回填存量', async () => {
    await clearFlag();
    const path = '/api/v1/tenant/settings/housing-filing';
    const contractId = await registerContract(await createHousingWithRoom());
    await signContract(contractId);
    expect((await req('GET', path, { token: adminToken })).body.data).toEqual({ enabled: false });
    const staff = await mintStaff({ label: 'RULES', authCodes: [AUTH_CODES.SYSTEM_RULES_MANAGE], visibleStoreIds: [DEMO_IDS.storePudong] });
    expect((await req('GET', path, { token: staff })).status).toBe(403);
    expect((await req('PUT', path, { token: staff, body: { enabled: true } })).status).toBe(403);
    expect((await req('PUT', path, { token: adminToken, body: { enabled: true, companyId: DEMO_IDS.companyBeta } })).status).toBe(400);
    expect((await req('GET', path, { token: adminToken })).body.data).toEqual({ enabled: false });

    const beta = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: seedPassword, companyId: DEMO_IDS.companyBeta },
    });
    expect(beta.status).toBe(200);
    const betaToken: string = beta.body.data.tokens.accessToken;
    const betaInitial = await req('GET', path, { token: betaToken });
    expect(betaInitial.status).toBe(200);
    const change = await req('PUT', path, { token: adminToken, body: { enabled: true } });
    expect(change.status, JSON.stringify(change.body)).toBe(200);
    expect(change.body.data).toEqual({ enabled: true });
    expect((await req('GET', path, { token: betaToken })).body.data).toEqual(betaInitial.body.data);
    const old = await req('GET', url(contractId), { token: adminToken });
    expect(old.status).toBe(200);
    expect(old.body.data).toEqual({ enabled: true, filing: null, canModify: false, allowedActions: [], events: [], hasMore: false, nextCursor: null });
    const closed = await req('PUT', path, { token: adminToken, body: { enabled: false } });
    expect(closed.status).toBe(200);
    expect(closed.body.data).toEqual({ enabled: false });
  });

  it.each(['renew', 'exchange', 'sublease'] as const)('真实 %s 路径只对在范围内的真签建档', async (action) => {
    await setFlag('BOOLEAN', 'ON');
    const parentId = await registerContract(await createHousingWithRoom());
    const { version } = await signContract(parentId);
    const target = action === 'exchange' ? await createHousingWithRoom() : null;
    const input = action === 'renew' ? { newContractEnd: '2027-02-28', newRentPrice: '1000.00' }
      : action === 'exchange' ? { mode: 'ORIGINAL_TERMS', targetRoomId: target?.roomId, exchangeDate: '2026-11-01', newRentPrice: '1000.00', newDepositMoney: '0.00' }
      : { subleaseDate: '2026-11-01', newTenantName: '测试-勿用 转租人', newTenantPhone: `138${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}` };
    const child = await req('POST', `/api/v1/contracts/${parentId}/${action}`, { token: adminToken, body: { version, ...input } });
    expect(child.status, JSON.stringify(child.body)).toBe(action === 'renew' ? 201 : 200);
    const childId = child.body.data.id ?? child.body.data.contractId;
    expect(typeof childId).toBe('string');
    expect(childId).not.toBe(parentId);
    createdContractIds.push(childId);
    const stored = await db.withTenant(companyId, (tx) => tx.contractTreaty.findUniqueOrThrow({
      where: { id: childId }, select: { signStatus: true, contractNature: true },
    }));
    expect(stored.signStatus).toBe('SIGNED');
    const read = await req('GET', url(childId), { token: adminToken });
    expect(read.status).toBe(200);
    if (action === 'sublease') {
      expect(stored.contractNature).toBe('SUBLEASE');
      expect(read.body.data.filing).toBeNull();
    } else {
      expect(stored.contractNature).toBe(action === 'renew' ? 'RENEWAL' : 'ROOM_EXCHANGE');
      expect(read.body.data.filing).toMatchObject({ status: 'PENDING_ENTRY', version: 1 });
    }
    expect(read.body.data.events).toEqual([]);
  });

  it('开关关闭：读只回门禁结果，写 404，既有备案不泄露也不写', async () => {
    const { housingId, roomId } = await createHousingWithRoom();
    const contractId = await registerContract({ housingId, roomId });
    await seedFiling(contractId);
    await clearFlag();

    const read = await req('GET', url(contractId), { token: adminToken });
    expect(read.status).toBe(200);
    expect(read.body.data).toEqual({ enabled: false, filing: null, canModify: false, allowedActions: [], events: [], hasMore: false, nextCursor: null });

    const write = await req('PATCH', url(contractId), {
      token: adminToken,
      body: { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-12-01' },
    });
    expect(write.status).toBe(404);
    const stored = await db.withTenant(companyId, (tx) =>
      tx.contractHousingFiling.findUniqueOrThrow({ where: { companyId_contractId: { companyId, contractId } } }));
    expect(stored).toMatchObject({ status: 'PENDING_ENTRY', version: 1 });
  });

  it('开关异常值同样视为关闭', async () => {
    const { housingId, roomId } = await createHousingWithRoom();
    const contractId = await registerContract({ housingId, roomId });
    await setFlag('BOOLEAN', 'YES');
    const read = await req('GET', url(contractId), { token: adminToken });
    expect(read.body.data.enabled).toBe(false);
  });

  it('管理员走完整状态链并在流水里留下业务日与操作人', async () => {
    const { housingId, roomId } = await createHousingWithRoom();
    const contractId = await registerContract({ housingId, roomId });
    await seedFiling(contractId);
    await setFlag('BOOLEAN', 'ON');

    const empty = await req('GET', url(contractId), { token: adminToken });
    expect(empty.body.data).toMatchObject({
      enabled: true, filing: { status: 'PENDING_ENTRY', version: 1, acceptedOn: null },
      canModify: true, allowedActions: ['MARK_ENTERED'], events: [], hasMore: false,
    });

    const entered = await req('PATCH', url(contractId), {
      token: adminToken,
      body: { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-12-01' },
    });
    expect(entered.status).toBe(200);
    expect(entered.body.data).toEqual({ status: 'ENTERED', version: 2 });

    const afterEnter = await req('GET', url(contractId), { token: adminToken });
    expect(afterEnter.body.data.filing).toMatchObject({ status: 'ENTERED', version: 2, acceptedOn: '2026-12-01' });
    expect(afterEnter.body.data.events).toHaveLength(1);
    expect(afterEnter.body.data.events[0]).toMatchObject({
      fromStatus: 'PENDING_ENTRY', toStatus: 'ENTERED', acceptedOn: '2026-12-01', operatorRemoved: false,
    });
  });

  it('非法动作与旧版本分别回 409，且不写状态与流水', async () => {
    const { housingId, roomId } = await createHousingWithRoom();
    const contractId = await registerContract({ housingId, roomId });
    await seedFiling(contractId);
    await setFlag('BOOLEAN', 'ON');

    const skipped = await req('PATCH', url(contractId), {
      token: adminToken,
      body: { action: 'MARK_FILED', expectedVersion: 1, finalReviewedOn: '2026-12-03' },
    });
    expect(skipped.status).toBe(409);
    expect(skipped.body.error.code).toBe('HOUSING_FILING_INVALID_TRANSITION');

    const entered = await req('PATCH', url(contractId), {
      token: adminToken,
      body: { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-12-01' },
    });
    expect(entered.status).toBe(200);

    const stale = await req('PATCH', url(contractId), {
      token: adminToken,
      body: { action: 'SUBMIT_FINAL_REVIEW', expectedVersion: 1 },
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');

    const stored = await db.withTenant(companyId, async (tx) => ({
      filing: await tx.contractHousingFiling.findUniqueOrThrow({ where: { companyId_contractId: { companyId, contractId } } }),
      events: await tx.contractHousingFilingEvent.count({ where: { contractId } }),
    }));
    expect(stored.filing).toMatchObject({ status: 'ENTERED', version: 2 });
    expect(stored.events).toBe(1);
  });

  it('载荷夹带合同或操作人字段、缺业务日、未来日期均为 400 且零写入', async () => {
    const { housingId, roomId } = await createHousingWithRoom();
    const contractId = await registerContract({ housingId, roomId });
    await seedFiling(contractId);
    await setFlag('BOOLEAN', 'ON');

    for (const body of [
      { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-12-01', contractId },
      { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-12-01', operatorUserId: DEMO_IDS.userAdmin },
      { action: 'MARK_ENTERED', expectedVersion: 1 },
      { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2999-01-01' },
    ]) {
      const res = await req('PATCH', url(contractId), { token: adminToken, body });
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    const stored = await db.withTenant(companyId, (tx) =>
      tx.contractHousingFiling.findUniqueOrThrow({ where: { companyId_contractId: { companyId, contractId } } }));
    expect(stored).toMatchObject({ status: 'PENDING_ENTRY', version: 1, acceptedOn: null });
  });

  it('权限矩阵：仅查看可读不可写；仅编辑/签字连读都 403；双码超范围 404', async () => {
    const { housingId, roomId } = await createHousingWithRoom();
    const contractId = await registerContract({ housingId, roomId });
    await seedFiling(contractId);
    await setFlag('BOOLEAN', 'ON');

    const viewer = await mintStaff({ label: 'VIEW', authCodes: [AUTH_CODES.CONTRACT_TREATY_VIEW], visibleStoreIds: [DEMO_IDS.storePudong] });
    const viewerRead = await req('GET', url(contractId), { token: viewer });
    expect(viewerRead.status).toBe(200);
    expect(viewerRead.body.data).toMatchObject({ canModify: false, allowedActions: [], filing: { version: 1 } });
    const viewerWrite = await req('PATCH', url(contractId), {
      token: viewer,
      body: { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-12-01' },
    });
    expect(viewerWrite.status).toBe(403);

    const editor = await mintStaff({ label: 'EDIT', authCodes: [AUTH_CODES.CONTRACT_TREATY_CREATE], visibleStoreIds: [DEMO_IDS.storePudong] });
    expect((await req('GET', url(contractId), { token: editor })).status).toBe(403);
    expect((await req('PATCH', url(contractId), {
      token: editor, body: { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-12-01' },
    })).status).toBe(403);

    const signer = await mintStaff({ label: 'SIGN', authCodes: [AUTH_CODES.CONTRACT_TREATY_SIGN], visibleStoreIds: [DEMO_IDS.storePudong] });
    expect((await req('GET', url(contractId), { token: signer })).status).toBe(403);

    const outsider = await mintStaff({
      label: 'OUT', authCodes: [AUTH_CODES.CONTRACT_TREATY_VIEW, AUTH_CODES.CONTRACT_TREATY_CREATE],
      visibleStoreIds: [DEMO_IDS.storePudong], storeId: DEMO_IDS.storeXuhui,
    });
    const outRead = await req('GET', url(contractId), { token: outsider });
    expect(outRead.status).toBe(404);
    const outWrite = await req('PATCH', url(contractId), {
      token: outsider, body: { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-12-01' },
    });
    expect(outWrite.status).toBe(404);
  });

  it('双码同范围能读但合同无 roomId 且无活动房间时必须 404，并保持零写入', async () => {
    const { housingId, roomId } = await createHousingWithRoom();
    const contractId = await registerContract({ housingId, roomId });
    await seedFiling(contractId);
    await setFlag('BOOLEAN', 'ON');
    await db.withTenant(companyId, async (tx) => {
      await tx.contractTreaty.update({ where: { id: contractId }, data: { roomId: null } });
      await tx.room.updateMany({ where: { housingId }, data: { deletedAt: new Date() } });
    });

    const operator = await mintStaff({
      label: 'NOROOM', authCodes: [AUTH_CODES.CONTRACT_TREATY_VIEW, AUTH_CODES.CONTRACT_TREATY_CREATE],
      visibleStoreIds: [DEMO_IDS.storePudong],
    });
    const operatorRead = await req('GET', url(contractId), { token: operator });
    expect(operatorRead.status).toBe(200);
    expect(operatorRead.body.data).toMatchObject({ canModify: false, allowedActions: [], filing: { version: 1 } });
    const write = await req('PATCH', url(contractId), {
      token: operator, body: { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-12-01' },
    });
    expect(write.status).toBe(404);
    const stored = await db.withTenant(companyId, (tx) =>
      tx.contractHousingFiling.findUniqueOrThrow({ where: { companyId_contractId: { companyId, contractId } } }));
    expect(stored).toMatchObject({ status: 'PENDING_ENTRY', version: 1 });
    const fullRangeRead = await req('GET', url(contractId), { token: adminToken });
    expect(fullRangeRead.status).toBe(200);
    expect(fullRangeRead.body.data).toMatchObject({ canModify: true, allowedActions: ['MARK_ENTERED'] });
    const fullRangeWrite = await req('PATCH', url(contractId), {
      token: adminToken, body: { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-12-01' },
    });
    expect(fullRangeWrite.status).toBe(200);
    expect(fullRangeWrite.body.data).toEqual({ status: 'ENTERED', version: 2 });
  });

  it('双码可读但合同运营范围不通过：非空真实房间下 GET 200 / canModify=false，PATCH 404 零写入', async () => {
    await setFlag('BOOLEAN', 'ON');
    const { housingId, roomId } = await createHousingWithRoom();
    const contractId = await registerContract({ housingId, roomId });
    await seedFiling(contractId);
    const outsider = await mintStaff({
      label: 'OUTSCOPE', authCodes: [AUTH_CODES.CONTRACT_TREATY_VIEW, AUTH_CODES.CONTRACT_TREATY_CREATE],
      visibleStoreIds: [DEMO_IDS.storePudong], primaryScopeMode: 'SELF_RELATED',
    });
    // 房间真实存在且未删除，就在该员工的可见门店内：读范围与双码都成立，只有运营范围不通过。
    const room = await db.withTenant(companyId, (tx) => tx.room.findUniqueOrThrow({
      where: { id: roomId }, select: { id: true, storeId: true, deletedAt: true },
    }));
    expect(room).toEqual({ id: roomId, storeId: DEMO_IDS.storePudong, deletedAt: null });
    const detail = await req('GET', `/api/v1/contracts/${contractId}`, { token: outsider });
    expect(detail.status).toBe(200);
    const read = await req('GET', url(contractId), { token: outsider });
    expect(read.status).toBe(200);
    expect(read.body.data).toMatchObject({
      enabled: true, canModify: false, allowedActions: [], filing: { status: 'PENDING_ENTRY', version: 1 },
    });
    expect(read.body.data.events).toEqual([]);
    const write = await req('PATCH', url(contractId), {
      token: outsider, body: { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-12-01' },
    });
    expect(write.status).toBe(404);
    expect(write.body).not.toHaveProperty('data');
    const stored = await db.withTenant(companyId, (tx) =>
      tx.contractHousingFiling.findUniqueOrThrow({ where: { companyId_contractId: { companyId, contractId } } }));
    expect(stored).toMatchObject({ status: 'PENDING_ENTRY', version: 1 });
    expect(await db.withTenant(companyId, (tx) => tx.contractHousingFilingEvent.count({ where: { contractId } }))).toBe(0);
    // 对照：同一合同、同一时间在企业管理员下运营范围通过，证明差异只来自这道门本身。
    const adminRead = await req('GET', url(contractId), { token: adminToken });
    expect(adminRead.status).toBe(200);
    expect(adminRead.body.data).toMatchObject({ canModify: true, allowedActions: ['MARK_ENTERED'] });
    const adminWrite = await req('PATCH', url(contractId), {
      token: adminToken, body: { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-12-01' },
    });
    expect(adminWrite.status).toBe(200);
    expect(adminWrite.body.data).toEqual({ status: 'ENTERED', version: 2 });
  });

  it('跨企与软删合同统一 404，不泄露版本、状态或流水', async () => {
    const { housingId, roomId } = await createHousingWithRoom();
    const contractId = await registerContract({ housingId, roomId });
    await seedFiling(contractId);
    await setFlag('BOOLEAN', 'ON');

    const before = await req('GET', url(contractId), { token: adminToken });
    expect(before.status).toBe(200);
    const beta = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: seedPassword, companyId: DEMO_IDS.companyBeta },
    });
    expect(beta.status).toBe(200);
    const betaToken: string = beta.body.data.tokens.accessToken;
    const betaProfile = await req('GET', '/api/v1/auth/me', { token: betaToken });
    expect(betaProfile.status).toBe(200);
    expect(betaProfile.body.data.companyId).toBe(DEMO_IDS.companyBeta);
    const crossRead = await req('GET', url(contractId), { token: betaToken });
    expect(crossRead.status).toBe(404);
    const crossWrite = await req('PATCH', url(contractId), {
      token: betaToken, body: { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-12-01' },
    });
    expect(crossWrite.status).toBe(404);
    expect(crossRead.body).not.toHaveProperty('data');
    expect(crossWrite.body).not.toHaveProperty('data');
    const after = await req('GET', url(contractId), { token: adminToken });
    expect(after.status).toBe(200);
    expect(after.body.data).toEqual(before.body.data);

    await db.withTenant(companyId, (tx) =>
      tx.contractTreaty.update({ where: { id: contractId }, data: { deletedAt: new Date() } }));
    const read = await req('GET', url(contractId), { token: adminToken });
    expect(read.status).toBe(404);
    const write = await req('PATCH', url(contractId), {
      token: adminToken, body: { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-12-01' },
    });
    expect(write.status).toBe(404);
  });

  it('真签成时按开关自动建档；关闭时不建档；重复签约不覆写不增流水', async () => {
    const on = await createHousingWithRoom();
    const onContract = await registerContract(on);
    await setFlag('BOOLEAN', 'ON');
    await signContract(onContract);
    const filed = await db.withTenant(companyId, (tx) =>
      tx.contractHousingFiling.findUnique({ where: { companyId_contractId: { companyId, contractId: onContract } } }));
    expect(filed).toMatchObject({ status: 'PENDING_ENTRY', version: 1 });
    expect(await db.withTenant(companyId, (tx) =>
      tx.contractHousingFilingEvent.count({ where: { contractId: onContract } }))).toBe(0);

    const off = await createHousingWithRoom();
    const offContract = await registerContract(off);
    await clearFlag();
    await signContract(offContract);
    expect(await db.withTenant(companyId, (tx) =>
      tx.contractHousingFiling.findUnique({ where: { companyId_contractId: { companyId, contractId: offContract } } }))).toBeNull();
  });

  it('租前审核通过也不建档；之后真签只建一条且重复请求不覆写', async () => {
    await withSignAuditGates({ tenantsBefore: true, tenantsAfter: false }, async () => {
      await setFlag('BOOLEAN', 'ON');
      const contractId = await registerContract(await createHousingWithRoom());
      const readContract = () => db.withTenant(companyId, (tx) => tx.contractTreaty.findUniqueOrThrow({
        where: { id: contractId }, select: { signStatus: true, contractStatus: true },
      }));
      expect(await readContract()).toEqual({ signStatus: 'PENDING_SIGN', contractStatus: 'PENDING_BEFORE_AUDIT' });
      expect(await readFilingOnSign(contractId)).toEqual({ filing: null, eventCount: 0 });
      const approval = await db.withTenant(companyId, (tx) => tx.approvalInstance.findFirstOrThrow({
        where: { bizEntityId: contractId, bizScene: 'TENANT_BEFORE_SIGN', auditStatus: 'PENDING' },
        select: { id: true, version: true },
      }));
      const approved = await req('POST', `/api/v1/approvals/${approval.id}/decision`, {
        token: adminToken,
        body: { decision: 'APPROVE', comment: '测试租前审核通过', version: approval.version },
      });
      expect(approved.status).toBe(200);
      expect(await readContract()).toEqual({ signStatus: 'PENDING_SIGN', contractStatus: 'TO_BE_SIGNED' });
      expect(await readFilingOnSign(contractId)).toEqual({ filing: null, eventCount: 0 });
      await signContract(contractId);
      expect(await readContract()).toEqual({ signStatus: 'SIGNED', contractStatus: 'ACTIVE' });
      const signed = await readFilingOnSign(contractId);
      expect(signed).toMatchObject({ filing: { status: 'PENDING_ENTRY', version: 1 }, eventCount: 0 });
      const duplicate = await req('POST', `/api/v1/contracts/${contractId}/sign`, {
        token: adminToken, body: { signMode: 'PAPER_UPLOAD', paperFileUrls: [] },
      });
      expect(duplicate.status).toBe(409);
      expect(await readFilingOnSign(contractId)).toEqual(signed);
    });
  });

  it('签约后段审计在同事务读到备案后失败，合同、房间、备案、审批全部回滚', async () => {
    await withSignAuditGates({ tenantsBefore: false, tenantsAfter: true }, async () => {
      await setFlag('BOOLEAN', 'ON');
      const room = await createHousingWithRoom();
      const contractId = await registerContract(room);
      const readSignSideEffects = () => db.withTenant(companyId, async (tx) => ({
        contract: await tx.contractTreaty.findUniqueOrThrow({ where: { id: contractId } }),
        room: await tx.room.findUniqueOrThrow({ where: { id: room.roomId } }),
        approvals: await tx.approvalInstance.findMany({ where: { bizEntityId: contractId }, orderBy: { id: 'asc' } }),
      }));
      const before = await readSignSideEffects();
      expect(before.contract).toMatchObject({ signStatus: 'PENDING_SIGN', contractStatus: 'TO_BE_SIGNED' });
      expect(before.approvals).toEqual([]);
      expect(await readFilingOnSign(contractId)).toEqual({ filing: null, eventCount: 0 });
      const migrator = createMigratorPrismaClient(process.env.MIGRATOR_DATABASE_URL);
      try {
        await migrator.$transaction(async (tx) => {
          await tx.$executeRaw`CREATE FUNCTION public.sku298_fail_after_filing() RETURNS trigger
            LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
            BEGIN
              IF NEW.biz_entity_id = TG_ARGV[0]::uuid AND NEW.biz_scene = 'TENANT_AFTER_SIGN'
                AND EXISTS (SELECT 1 FROM public.contract_housing_filings
                    WHERE company_id = NEW.company_id AND contract_id = NEW.biz_entity_id)
              THEN RAISE EXCEPTION 'SKU-298 test: force failure after filing'; END IF;
              RETURN NEW;
            END $$`;
          const [trigger] = await tx.$queryRaw<{ ddl: string }[]>`SELECT format(
            'CREATE TRIGGER sku298_fail_after_filing BEFORE INSERT ON public.approval_instances
             FOR EACH ROW EXECUTE FUNCTION public.sku298_fail_after_filing(%L)', ${contractId}::text
          ) AS ddl`;
          if (!trigger) throw new Error('隔离数据库未生成测试触发器语句');
          await tx.$executeRawUnsafe(trigger.ddl);
        });
        try {
          const failed = await req('POST', `/api/v1/contracts/${contractId}/sign`, {
            token: adminToken, body: { signMode: 'PAPER_UPLOAD', paperFileUrls: [] },
          });
          expect(failed.status).toBe(500);
          expect(failed.body).not.toHaveProperty('data');
          expect(await readSignSideEffects()).toEqual(before);
          expect(await readFilingOnSign(contractId)).toEqual({ filing: null, eventCount: 0 });
        } finally {
          await migrator.$transaction(async (tx) => {
            await tx.$executeRaw`DROP TRIGGER sku298_fail_after_filing ON public.approval_instances`;
            await tx.$executeRaw`DROP FUNCTION public.sku298_fail_after_filing()`;
          });
        }
      } finally {
        await migrator.$disconnect();
      }
      await signContract(contractId);
      const after = await readSignSideEffects();
      expect(after.contract).toMatchObject({ signStatus: 'SIGNED', contractStatus: 'PENDING_AFTER_AUDIT' });
      expect(after.room).toMatchObject({ leaseState: 'LEASED', activeContractId: contractId });
      expect(after.approvals.map(({ bizScene, auditStatus }) => ({ bizScene, auditStatus })))
        .toEqual([{ bizScene: 'TENANT_AFTER_SIGN', auditStatus: 'PENDING' }]);
      expect(await readFilingOnSign(contractId)).toMatchObject({
        filing: { status: 'PENDING_ENTRY', version: 1 }, eventCount: 0,
      });
    });
  });

  it('真实 PATCH 终止备案后，房间入住、账单与退房退款单前后逐项无变化', async () => {
    await setFlag('BOOLEAN', 'ON');
    const room = await createHousingWithRoom();
    const contractId = await registerContract(room);
    await signContract(contractId);
    const checkout = await req('POST', '/api/v1/wechat/checkout-requests', {
      token: adminToken,
      body: {
        contractId, requestType: 'CHECKOUT', expectedDate: '2026-12-20', reason: '测试-勿用 298 退房退款登记',
        refundAccountName: '测试-勿用 退款人', refundBankName: '测试-勿用 银行',
        refundBranchName: '测试-勿用 支行', refundAccountNo: '6222020000000123',
      },
    });
    expect(checkout.status, JSON.stringify(checkout.body)).toBe(201);
    const snapshotBusiness = () => db.withTenant(companyId, async (tx) => {
      const bills = await tx.financeBill.findMany({ where: { contractId }, orderBy: { id: 'asc' } });
      return {
        contract: await tx.contractTreaty.findUniqueOrThrow({ where: { id: contractId } }),
        room: await tx.room.findUniqueOrThrow({ where: { id: room.roomId } }),
        bills,
        billItems: await tx.financeBillItem.findMany({ where: { billId: { in: bills.map((b) => b.id) } }, orderBy: { id: 'asc' } }),
        deposits: await tx.roomDepositRecord.findMany({ where: { roomId: room.roomId }, orderBy: { id: 'asc' } }),
        checkoutRequests: await tx.checkoutSubleaseRequest.findMany({ where: { contractId }, orderBy: { id: 'asc' } }),
      };
    });
    try {
      const before = await snapshotBusiness();
      expect(before.room).toMatchObject({ leaseState: 'LEASED', activeContractId: contractId });
      expect(before.bills.length).toBeGreaterThan(0);
      expect(before.billItems.length).toBeGreaterThan(0);
      expect(before.checkoutRequests).toHaveLength(1);
      expect(before.checkoutRequests[0]).toMatchObject({
        requestType: 'CHECKOUT', status: 'PENDING', refundAccountName: '测试-勿用 退款人', refundBankName: '测试-勿用 银行',
      });
      for (const [attempt, command] of [
        [1, { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-12-01' }],
        [2, { action: 'SUBMIT_FINAL_REVIEW', expectedVersion: 2 }],
        [3, { action: 'REJECT_FINAL_REVIEW', expectedVersion: 3, finalReviewedOn: '2026-12-02' }],
        [4, { action: 'TERMINATE_CONTRACT', expectedVersion: 4 }],
      ] as const) {
        const step = await req('PATCH', url(contractId), { token: adminToken, body: command });
        expect(step.status, `备案第 ${attempt} 步：${JSON.stringify(step.body)}`).toBe(200);
      }
      expect(await snapshotBusiness()).toEqual(before);
      const filing = await db.withTenant(companyId, (tx) =>
        tx.contractHousingFiling.findUniqueOrThrow({ where: { companyId_contractId: { companyId, contractId } } }));
      expect(filing).toMatchObject({ status: 'FINAL_REJECTED', finalReviewResult: 'TERMINATE_CONTRACT', version: 5 });
      const events = await db.withTenant(companyId, (tx) =>
        tx.contractHousingFilingEvent.findMany({ where: { contractId }, orderBy: { occurredAt: 'asc' } }));
      expect(events.map((event) => `${event.fromStatus}>${event.toStatus}`))
        .toEqual(['PENDING_ENTRY>ENTERED', 'ENTERED>FINAL_REVIEW', 'FINAL_REVIEW>FINAL_REJECTED', 'FINAL_REJECTED>FINAL_REJECTED']);
    } finally {
      await db.withTenant(companyId, (tx) => tx.checkoutSubleaseRequest.deleteMany({ where: { contractId } }));
    }
  });

  it('开启企业内待签转租批准后真签成功，但备案与流水始终为零', async () => {
    await setFlag('BOOLEAN', 'ON');
    const parentId = await registerContract(await createHousingWithRoom());
    const { version } = await signContract(parentId);
    expect(await readFilingOnSign(parentId)).toMatchObject({ filing: { status: 'PENDING_ENTRY', version: 1 }, eventCount: 0 });

    await withSignAuditGates({ tenantsBefore: true, tenantsAfter: false }, async () => {
      const created = await req('POST', `/api/v1/contracts/${parentId}/sublease`, {
        token: adminToken,
        body: {
          version, subleaseDate: '2026-11-01', newTenantName: '测试-勿用 待签转租人',
          newTenantPhone: `138${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}`,
        },
      });
      expect(created.status).toBe(200);
      const contractId: string = created.body.data.id;
      expect(typeof contractId).toBe('string');
      expect(contractId).not.toBe(parentId);
      createdContractIds.push(contractId);
      const readContract = () => db.withTenant(companyId, (tx) => tx.contractTreaty.findUniqueOrThrow({
        where: { id: contractId }, select: { signStatus: true, contractStatus: true, contractNature: true },
      }));
      expect(await readContract()).toEqual({ signStatus: 'PENDING_SIGN', contractStatus: 'PENDING_BEFORE_AUDIT', contractNature: 'SUBLEASE' });
      expect(await readFilingOnSign(contractId)).toEqual({ filing: null, eventCount: 0 });
      const approval = await db.withTenant(companyId, (tx) => tx.approvalInstance.findFirstOrThrow({
        where: { bizEntityId: contractId, bizScene: 'TENANT_BEFORE_SIGN', auditStatus: 'PENDING' },
        select: { id: true, version: true },
      }));
      const approved = await req('POST', `/api/v1/approvals/${approval.id}/decision`, {
        token: adminToken,
        body: { decision: 'APPROVE', comment: '测试-勿用 转租审核通过', version: approval.version },
      });
      expect(approved.status).toBe(200);
      expect(await readContract()).toEqual({ signStatus: 'PENDING_SIGN', contractStatus: 'TO_BE_SIGNED', contractNature: 'SUBLEASE' });
      expect(await readFilingOnSign(contractId)).toEqual({ filing: null, eventCount: 0 });
      await signContract(contractId);
      expect(await readContract()).toEqual({ signStatus: 'SIGNED', contractStatus: 'ACTIVE', contractNature: 'SUBLEASE' });
      expect(await readFilingOnSign(contractId)).toEqual({ filing: null, eventCount: 0 });
    });
  });

  it('开启企业内房东合同真签成功，但备案与流水均为零，窄接口一律 404', async () => {
    await setFlag('BOOLEAN', 'ON');
    const room = await createHousingWithRoom();
    const created = await req('POST', '/api/v1/contracts', {
      token: adminToken,
      body: {
        rentType: 'LANDLORD_PAYABLE', businessType: 'WHOLE', housingId: room.housingId,
        counterpartyName: '测试-勿用 房东', counterpartyPhone: '13900000298',
        contractStart: '2026-01-01', contractEnd: '2026-12-31', rentPrice: '1000.00',
        depositMoney: '0.00', paymentMethodCode: 'monthly',
      },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const contractId = created.body.data.id as string;
    createdContractIds.push(contractId);
    const signed = await req('POST', `/api/v1/contracts/${contractId}/sign`, {
      token: adminToken, body: { signMode: 'PAPER_UPLOAD', paperFileUrls: [] },
    });
    expect(signed.status, JSON.stringify(signed.body)).toBe(200);
    expect(signed.body.data).toMatchObject({ rentType: 'LANDLORD_PAYABLE', signStatus: 'SIGNED' });
    expect(await readFilingOnSign(contractId)).toEqual({ filing: null, eventCount: 0 });
    const read = await req('GET', url(contractId), { token: adminToken });
    expect(read.status).toBe(404);
    expect(read.body).not.toHaveProperty('data');
    const write = await req('PATCH', url(contractId), {
      token: adminToken, body: { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-12-01' },
    });
    expect(write.status).toBe(404);
    expect(await readFilingOnSign(contractId)).toEqual({ filing: null, eventCount: 0 });
  });
});

describe('住建备案同事务顺序（真实锁，不用测试钩子）', () => {
  let migrator: ReturnType<typeof createMigratorPrismaClient>;

  beforeEach(() => {
    migrator = createMigratorPrismaClient(process.env.MIGRATOR_DATABASE_URL);
  });
  afterEach(async () => {
    await migrator.$disconnect();
  });

  async function witnessBlocking(blockerPid: number): Promise<number> {
    const deadline = Date.now() + 1_000;
    do {
      const [row] = await migrator.$queryRaw<{ pid: number }[]>`
        SELECT pid FROM pg_stat_activity WHERE ${blockerPid}::int = ANY(pg_blocking_pids(pid)) ORDER BY pid LIMIT 1`;
      if (row) return row.pid;
      await pause(5);
    } while (Date.now() < deadline);
    throw new Error(`未观察到等待测试连接 ${blockerPid} 释放行锁的会话`);
  }

  async function holdRow(lock: (tx: Prisma.TransactionClient) => Promise<unknown>) {
    let release!: () => void;
    let ready!: (pid: number) => void;
    const finish = new Promise<void>((resolve) => { release = resolve; });
    const locked = new Promise<number>((resolve) => { ready = resolve; });
    const done = migrator.$transaction(async (tx) => {
      await lock(tx);
      const [info] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      if (!info) throw new Error('隔离数据库没有返回持锁连接 PID');
      ready(info.pid);
      await finish;
    });
    const pid = await Promise.race([locked, done.then(() => { throw new Error('持锁事务提前结束'); })]);
    return { pid, release, done };
  }

  async function commitWhilePatchWaits(input: {
    lock: (tx: Prisma.TransactionClient) => Promise<unknown>;
    mutate: (tx: Prisma.TransactionClient) => Promise<unknown>;
    patch: () => ReturnType<typeof req>;
  }) {
    let signal!: (pid: number) => void;
    let finish!: (write: boolean) => void;
    const ready = new Promise<number>((resolve) => { signal = resolve; });
    const ordered = new Promise<boolean>((resolve) => { finish = resolve; });
    const holder = migrator.$transaction(async (tx) => {
      await input.lock(tx);
      const [row] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      if (!row) throw new Error('隔离数据库没有返回持锁连接 PID');
      signal(row.pid);
      if (await ordered) await input.mutate(tx);
    });
    const pid = await Promise.race([ready, holder.then(() => { throw new Error('持锁事务提前结束'); })]);
    const pending = input.patch();
    try {
      await witnessBlocking(pid);
      finish(true);
      await holder;
      return await pending;
    } finally {
      finish(false);
      await Promise.allSettled([holder, pending]);
    }
  }

  async function fixture() {
    const { housingId, roomId } = await createHousingWithRoom();
    const contractId = await registerContract({ housingId, roomId });
    await seedFiling(contractId);
    await setFlag('BOOLEAN', 'ON');
    const operator = await mintStaff({
      label: 'ORDER', authCodes: [AUTH_CODES.CONTRACT_TREATY_VIEW, AUTH_CODES.CONTRACT_TREATY_CREATE],
      visibleStoreIds: [DEMO_IDS.storePudong],
    });
    const memberId = createdMemberIds.at(-1);
    const positionId = createdPositionIds.at(-1);
    if (!memberId || !positionId) throw new Error('缺少岗位测试夹具');
    const entered = await req('PATCH', url(contractId), {
      token: adminToken, body: { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-12-01' },
    });
    expect(entered.status).toBe(200);
    const read = () => req('GET', url(contractId), { token: adminToken });
    const previous = await read();
    expect(previous.status).toBe(200);
    expect(previous.body.data.events).toHaveLength(1);
    const payload = { action: 'SUBMIT_FINAL_REVIEW', expectedVersion: 2 };
    const patch = () => req('PATCH', url(contractId), { token: operator, body: payload });
    const stored = () => db.withTenant(companyId, (tx) =>
      tx.contractHousingFiling.findUniqueOrThrow({ where: { companyId_contractId: { companyId, contractId } } }));
    return { housingId, roomId, contractId, patch, stored, operator, memberId, positionId, read, previous };
  }

  async function noRoomFixture() {
    await setFlag('BOOLEAN', 'ON');
    const { housingId, roomId } = await createHousingWithRoom();
    const contractId = await registerContract({ housingId, roomId });
    await seedFiling(contractId);
    expect((await req('PATCH', url(contractId), {
      token: adminToken, body: { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-12-01' },
    })).status).toBe(200);
    const operator = await mintStaff({
      label: 'SELFROOM', authCodes: [AUTH_CODES.CONTRACT_TREATY_VIEW, AUTH_CODES.CONTRACT_TREATY_CREATE],
      visibleStoreIds: [DEMO_IDS.storePudong], dataRange: 'SELF',
    });
    const memberId = createdMemberIds.at(-1);
    if (!memberId) throw new Error('缺少岗位测试夹具');
    await db.withTenant(companyId, async (tx) => {
      await tx.contractTreaty.update({ where: { id: contractId }, data: { roomId: null } });
      await tx.room.updateMany({ where: { housingId }, data: { deletedAt: new Date() } });
      await tx.housing.update({ where: { id: housingId }, data: { creatorMemberId: memberId } });
    });
    const staffRead = () => req('GET', url(contractId), { token: operator });
    const before = await staffRead();
    expect(before.status).toBe(200);
    expect(before.body.data.filing).toMatchObject({ status: 'ENTERED', version: 2 });
    expect(before.body.data.events).toHaveLength(1);
    expect(before.body.data.canModify).toBe(false);
    const previous = await req('GET', url(contractId), { token: adminToken });
    expect(previous.status).toBe(200);
    const patch = () => req('PATCH', url(contractId), {
      token: operator, body: { action: 'SUBMIT_FINAL_REVIEW', expectedVersion: 2 },
    });
    const createRoom = (visible = false) => req('POST', '/api/v1/rooms', {
      token: adminToken, body: { housingId, roomNumber: '测试-勿用 首房', pricingAmount: '1000.00',
        ...(visible ? { salesmanMemberId: memberId } : {}) },
    });
    return { contractId, housingId, memberId, previous, staffRead, patch, createRoom };
  }

  it.each(['先拒后插', '先插后复验'] as const)('有限范围首间不可见房：%s 不改备案', async (order) => {
    const t = await noRoomFixture();
    const held = await holdRow(order === '先拒后插'
      ? (tx) => tx.$queryRaw`SELECT id FROM housings WHERE id = ${t.housingId}::uuid FOR UPDATE`
      : (tx) => tx.$queryRaw`SELECT id FROM company_members WHERE id = ${t.memberId}::uuid FOR UPDATE`);
    let added: ReturnType<typeof t.createRoom> | undefined;
    let patched: ReturnType<typeof t.patch> | undefined;
    try {
      if (order === '先拒后插') {
        added = t.createRoom();
        await witnessBlocking(held.pid);
        patched = t.patch();
        expect((await patched).status).toBe(404);
        held.release();
      } else {
        patched = t.patch();
        await witnessBlocking(held.pid);
        added = t.createRoom();
        expect((await added).status).toBe(201);
        held.release();
      }
      const [created, rejected] = await Promise.all([added, patched]);
      expect(created.status).toBe(201);
      expect(rejected.status).toBe(404);
      expect(rejected.body).not.toHaveProperty('data');
      expect((await t.staffRead()).status).toBe(404);
      const after = await req('GET', url(t.contractId), { token: adminToken });
      expect(after.status).toBe(200);
      expect(after.body.data).toEqual(t.previous.body.data);
    } finally {
      held.release();
      await Promise.allSettled([held.done, added, patched]);
    }
  });

  it('有限范围无 roomId 时可依据同一间可见活动房写入', async () => {
    const t = await noRoomFixture();
    expect((await t.createRoom(true)).status).toBe(201);
    const before = await t.staffRead();
    expect(before.status).toBe(200);
    expect(before.body.data).toMatchObject({ canModify: true, allowedActions: ['SUBMIT_FINAL_REVIEW'] });
    const updated = await t.patch();
    expect(updated.status).toBe(200);
    expect(updated.body.data).toEqual({ status: 'FINAL_REVIEW', version: 3 });
    const after = await t.staffRead();
    expect(after.status).toBe(200);
    expect(after.body.data.events).toHaveLength(2);
    expect(after.body.data.events[1]).toEqual(t.previous.body.data.events[0]);
  });

  it('同岗位撤编辑码先于等待中的 PATCH 提交，拒绝且不泄露版本和状态', async () => {
    const t = await fixture();
    const settled = await commitWhilePatchWaits({
      lock: (tx) => tx.$queryRaw`SELECT id FROM position_permissions WHERE position_id = ${t.positionId}::uuid
        AND auth_code = ${AUTH_CODES.CONTRACT_TREATY_CREATE} FOR UPDATE`,
      mutate: (tx) => tx.positionPermission.deleteMany({ where: { positionId: t.positionId, authCode: AUTH_CODES.CONTRACT_TREATY_CREATE } }),
      patch: t.patch,
    });
    expect(settled.status).toBe(403);
    expect(settled.body).not.toHaveProperty('data');
    const after = await t.read();
    expect(after.status).toBe(200);
    expect(after.body.data).toEqual(t.previous.body.data);
  });

  it('真实退出先于等待中的 PATCH 提交，拒绝且有权回读保持原样', async () => {
    const t = await fixture();
    const { userId } = await db.withTenant(companyId, (tx) => tx.companyMember.findUniqueOrThrow({
      where: { id: t.memberId }, select: { userId: true },
    }));
    const session = await migrator.refreshSession.findFirstOrThrow({
      where: { userId, currentCompanyId: companyId, revokedAt: null }, select: { id: true },
    });
    const held = await holdRow((tx) => tx.$queryRaw`SELECT id FROM refresh_sessions WHERE id = ${session.id}::uuid FOR UPDATE`);
    const logout = req('POST', '/api/v1/auth/logout', { token: t.operator });
    let pending: ReturnType<typeof t.patch> | undefined;
    try {
      const logoutPid = await witnessBlocking(held.pid);
      pending = t.patch();
      await witnessBlocking(logoutPid);
      held.release();
      expect((await logout).status).toBe(204);
      const denied = await pending;
      expect(denied.status).toBe(404);
      expect(denied.body).not.toHaveProperty('data');
      const after = await t.read();
      expect(after.status).toBe(200);
      expect(after.body.data).toEqual(t.previous.body.data);
    } finally {
      held.release();
      await Promise.allSettled([held.done, logout, pending]);
    }
  });

  it('合同软删先提交：已排队的合法 PATCH 统一拒绝，状态、版本与流水保持不变', async () => {
    const t = await fixture();
    const eventsBefore = await db.withTenant(companyId, (tx) =>
      tx.contractHousingFilingEvent.findMany({ where: { contractId: t.contractId }, orderBy: { id: 'asc' } }));
    expect(eventsBefore).toHaveLength(1);
    expect(await t.stored()).toMatchObject({ status: 'ENTERED', version: 2 });
    const settled = await commitWhilePatchWaits({
      lock: (tx) => tx.$queryRaw`SELECT id FROM contract_treaties WHERE company_id = ${companyId}::uuid
        AND id = ${t.contractId}::uuid FOR UPDATE`,
      mutate: (tx) => tx.contractTreaty.update({ where: { id: t.contractId }, data: { deletedAt: new Date() } }),
      patch: t.patch,
    });
    expect(settled.status).toBe(404);
    expect(settled.body).not.toHaveProperty('data');
    expect(await t.stored()).toMatchObject({ status: 'ENTERED', version: 2 });
    const eventsAfter = await db.withTenant(companyId, (tx) =>
      tx.contractHousingFilingEvent.findMany({ where: { contractId: t.contractId }, orderBy: { id: 'asc' } }));
    expect(eventsAfter).toEqual(eventsBefore);
    const staffRead = await req('GET', url(t.contractId), { token: t.operator });
    expect(staffRead.status).toBe(404);
    expect(staffRead.body).not.toHaveProperty('data');
  });

  it.each(['转店先', '备案先'] as const)('真实转店与备案：%s提交', async (order) => {
    const t = await fixture();
    const prefix = await db.withTenant(companyId, (tx) => tx.storeFront.findUniqueOrThrow({
      where: { id: DEMO_IDS.storeXuhui }, select: { houseCodePrefix: true },
    }));
    await db.withTenant(companyId, (tx) => tx.storeFront.update({
      where: { id: DEMO_IDS.storeXuhui }, data: { houseCodePrefix: 'XH' },
    }));
    const workScope = await req('PUT', '/api/v1/auth/work-context', { token: adminToken, body: { mode: 'COMPANY' } });
    expect(workScope.status).toBe(200);
    const transfer = () => req('POST', '/api/v1/housings/transfer-store', {
      token: adminToken, body: { transferType: 1, businessType: 'WHOLE', beforeStoreId: DEMO_IDS.storePudong,
        afterStoreId: DEMO_IDS.storeXuhui, housingIds: [t.housingId] },
    });
    const held = await holdRow(order === '转店先'
      ? (tx) => tx.$queryRaw`SELECT id FROM rooms WHERE id = ${t.roomId}::uuid FOR UPDATE`
      : (tx) => tx.$queryRaw`SELECT id FROM contract_treaties WHERE id = ${t.contractId}::uuid FOR UPDATE`);
    let pendingTransfer: ReturnType<typeof transfer> | undefined;
    let pendingPatch: ReturnType<typeof t.patch> | undefined;
    try {
      if (order === '转店先') {
        pendingTransfer = transfer();
        const transferPid = await witnessBlocking(held.pid);
        pendingPatch = t.patch();
        await witnessBlocking(transferPid);
      } else {
        pendingPatch = t.patch();
        const patchPid = await witnessBlocking(held.pid);
        pendingTransfer = transfer();
        await witnessBlocking(patchPid);
      }
      held.release();
      const [moved, written] = await Promise.all([pendingTransfer, pendingPatch]);
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
      const target = await req('PUT', '/api/v1/auth/work-context', {
        token: adminToken, body: { mode: 'STORE', storeId: DEMO_IDS.storeXuhui },
      });
      expect(target.status).toBe(200);
      const after = await t.read();
      expect(after.status).toBe(200);
      if (order === '转店先') {
        expect(written.status).toBe(404);
        expect(written.body).not.toHaveProperty('data');
        expect(after.body.data).toEqual(t.previous.body.data);
      } else {
        expect(written.status).toBe(200);
        expect(written.body.data).toEqual({ status: 'FINAL_REVIEW', version: 3 });
        expect(after.body.data.filing).toMatchObject({ status: 'FINAL_REVIEW', version: 3 });
        expect(after.body.data.events).toHaveLength(2);
        expect(after.body.data.events[1]).toEqual(t.previous.body.data.events[0]);
        expect(after.body.data.events[0]).toMatchObject({ fromStatus: 'ENTERED', toStatus: 'FINAL_REVIEW' });
      }
      expect((await t.patch()).status).toBe(404);
    } finally {
      held.release();
      await Promise.allSettled([held.done, pendingTransfer, pendingPatch]);
      await req('PUT', '/api/v1/auth/work-context', { token: adminToken, body: { mode: 'COMPANY' } });
      await db.withTenant(companyId, (tx) => tx.storeFront.update({ where: { id: DEMO_IDS.storeXuhui }, data: prefix }));
    }
  });

  it.each([false, true])('HTTP 锁超预算后保持原记录；原版本重提（撤权=%s）', async (revoke) => {
    const t = await fixture();
    const held = await holdRow((tx) => tx.$queryRaw`SELECT id FROM contract_treaties WHERE id = ${t.contractId}::uuid FOR UPDATE`);
    try {
      const started = Date.now();
      const pending = t.patch();
      await witnessBlocking(held.pid);
      const busy = await pending;
      expect(Date.now() - started).toBeLessThan(2_500);
      expect(busy.status).toBe(503);
      expect(busy.body.error.code).toBe('HOUSING_FILING_RETRYABLE');
      expect(busy.body.error.message).toBe('备案繁忙，本次未保存，请稍后手动重新提交');
      expect(busy.body).not.toHaveProperty('data');
      expect(busy.headers['retry-after']).toBeUndefined();
      expect((await t.read()).body.data).toEqual(t.previous.body.data);
    } finally {
      held.release();
      await held.done;
    }
    if (revoke) {
      await db.withTenant(companyId, (tx) => tx.positionPermission.deleteMany({
        where: { positionId: t.positionId, authCode: AUTH_CODES.CONTRACT_TREATY_CREATE },
      }));
    }
    const explicit = await t.patch();
    const after = await t.read();
    expect(after.status).toBe(200);
    if (revoke) {
      expect(explicit.status).toBe(403);
      expect(explicit.body).not.toHaveProperty('data');
      expect(after.body.data).toEqual(t.previous.body.data);
    } else {
      expect(explicit.status).toBe(200);
      expect(explicit.body.data).toEqual({ status: 'FINAL_REVIEW', version: 3 });
      expect(after.body.data.filing).toMatchObject({ status: 'FINAL_REVIEW', version: 3 });
      expect(after.body.data.events).toHaveLength(2);
      expect(after.body.data.events[1]).toEqual(t.previous.body.data.events[0]);
    }
  });

  it('成员调组撤出先提交：旧 PATCH 复验读新身份后拒写入', async () => {
    const { patch, stored, memberId } = await fixture();
    const settled = await commitWhilePatchWaits({
      lock: (tx) => tx.$queryRaw`SELECT id FROM company_members WHERE id = ${memberId}::uuid FOR UPDATE`,
      mutate: (tx) => tx.companyMember.update({ where: { id: memberId }, data: { storeId: DEMO_IDS.storeXuhui } }),
      patch,
    });
    expect(settled.status).toBe(404);
    expect(await stored()).toMatchObject({ status: 'ENTERED', version: 2 });
  });

  it('开关关闭先提交：旧 PATCH 复验读关后拒写入，备案原样保留', async () => {
    const { patch, stored } = await fixture();
    const settled = await commitWhilePatchWaits({
      lock: (tx) => tx.$queryRaw`SELECT id FROM company_feature_flags WHERE company_id = ${companyId}::uuid AND flag_key = 'CONTRACT_HOUSING_FILING' FOR UPDATE`,
      mutate: (tx) => tx.companyFeatureFlag.update({
        where: { companyId_flagKey: { companyId, flagKey } }, data: { flagValue: 'OFF' },
      }),
      patch,
    });
    expect(settled.status).toBe(404);
    expect(await stored()).toMatchObject({ status: 'ENTERED', version: 2 });
  });
});

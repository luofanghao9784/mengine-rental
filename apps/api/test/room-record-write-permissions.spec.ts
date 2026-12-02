import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import { AUTH_CODES } from '@mengine/contracts';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { encryptPii, hashPassword, hmacBlindIndex, maskPhone } from '@mengine/domain-rules';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

describe('房间跟进和备忘写权限（#203）', () => {
  const companyId = DEMO_IDS.companyAlpha;
  const roomId = DEMO_IDS.roomAlphaJointA;
  const otherStoreRoomId = DEMO_IDS.roomAlphaXuhuiLeased;
  const tag = `TEST203-${randomUUID().slice(0, 18)}`;
  const followBody = { followType: 'TENANT_COMM', content: `测试-勿用 跟进 ${tag}` };
  const memoBody = { title: `测试-勿用 备忘 ${tag}`, remindAt: '2026-12-31T10:00:00.000Z' };
  const completeMemo = { isCompleted: true };
  const password = process.env.E2E_SEED_PASSWORD!;
  const userIds: string[] = [];
  const positionIds: string[] = [];
  const tokens = { reader: '', writer: '', superManager: '' };
  let app: NestFastifyApplication | undefined;
  let prisma: TenantPrismaService | undefined;

  async function request(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, token = '', body?: object) {
    const response = await app!.inject({
      method,
      url: `/api/v1${path}`,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      payload: body,
    });
    return { status: response.statusCode, data: response.body ? response.json().data : undefined };
  }

  async function login(account: string) {
    const response = await request('POST', '/auth/login', '', { account, password, companyId });
    expect(response.status).toBe(200);
    return response.data.tokens.accessToken as string;
  }

  async function createActor(suffix: string, authCodes: string[], isSuperManager: boolean) {
    const fakePhone = `000${randomInt(100_000_000).toString().padStart(8, '0')}`;
    const roleCode = `${tag}-${suffix}`;
    const username = `${roleCode}@example.invalid`.toLowerCase();
    const displayName = `测试-勿用 跟进备忘 ${suffix}`;
    const user = await prisma!.runtime.userAccount.create({
      data: {
        username,
        realName: displayName,
        phoneEncrypted: encryptPii(fakePhone),
        phoneHash: hmacBlindIndex(fakePhone),
        phoneMasked: maskPhone(fakePhone),
        passwordHash: hashPassword(password),
      },
    });
    userIds.push(user.id);
    const positionId = await prisma!.withTenant(companyId, async (tx) => {
      const permissions = await tx.platformPermissionCatalog.findMany({
        where: { authCode: { in: authCodes } },
      });
      const position = await tx.positionRole.create({
        data: { companyId, roleCode, roleName: displayName, dataRange: 'STORE', isSuperManager },
      });
      if (permissions.length > 0) {
        await tx.positionPermission.createMany({
          data: permissions.map(({ id, authCode }) => ({ companyId, positionId: position.id, permissionId: id, authCode })),
        });
      }
      await tx.companyMember.create({
        data: { companyId, storeId: DEMO_IDS.storePudong, positionId: position.id, userId: user.id, userNumber: roleCode, displayName },
      });
      return position.id;
    });
    positionIds.push(positionId);
    const token = await login(username);
    const profile = await request('GET', '/auth/me', token);
    expect(profile.status).toBe(200);
    expect(profile.data.isSuperManager).toBe(isSuperManager);
    expect([...profile.data.authCodes].sort()).toEqual([...authCodes].sort());
    return token;
  }

  async function createRecords(targetRoomId: string, token: string) {
    const follow = await request('POST', `/rooms/${targetRoomId}/follow-ups`, token, followBody);
    expect(follow.status).toBe(201);
    expect(follow.data).toMatchObject(followBody);
    const memo = await request('POST', `/rooms/${targetRoomId}/memos`, token, memoBody);
    expect(memo.status).toBe(201);
    expect(memo.data).toMatchObject({ ...memoBody, isCompleted: false });
    return { followUpId: follow.data.id as string, memoId: memo.data.id as string };
  }

  async function expectWritesDenied(
    targetRoomId: string, token: string, status: number, { followUpId, memoId }: Awaited<ReturnType<typeof createRecords>>,
  ) {
    const path = `/rooms/${targetRoomId}`;
    const writes = [
      ['POST', `${path}/follow-ups`, followBody],
      ['DELETE', `${path}/follow-ups/${followUpId}`],
      ['POST', `${path}/memos`, memoBody],
      ['PATCH', `${path}/memos/${memoId}`, completeMemo],
      ['DELETE', `${path}/memos/${memoId}`],
    ] as const;
    for (const [method, route, body] of writes) {
      expect((await request(method, route, token, body)).status, `${method} ${route}`).toBe(status);
    }
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(TenantPrismaService);
    tokens.reader = await createActor('VIEW', [AUTH_CODES.LEASE_HOUSING_VIEW], false);
    tokens.writer = await createActor('WRITE', [AUTH_CODES.LEASE_HOUSING_VIEW, AUTH_CODES.LEASE_HOUSING_WRITE], false);
    tokens.superManager = await createActor('SUPER', [], true);
    expect((await request('PUT', '/auth/work-context', tokens.superManager, { mode: 'COMPANY' })).status).toBe(200);
  });

  afterAll(async () => {
    try {
      if (prisma) {
        await prisma.withTenant(companyId, async (tx) => {
          await tx.roomFollowUpRecord.deleteMany({ where: { content: followBody.content } });
          await tx.roomMemoReminder.deleteMany({ where: { title: memoBody.title } });
          await tx.companyMember.deleteMany({ where: { userId: { in: userIds } } });
          await tx.positionRole.deleteMany({ where: { id: { in: positionIds } } });
        });
        await prisma.runtime.userAccount.deleteMany({ where: { id: { in: userIds } } });
      }
    } finally {
      await app?.close();
    }
  });

  it('仅 view：五个写接口均返回 403，两个详情接口仍读取原有记录', async () => {
    const records = await createRecords(roomId, tokens.superManager);
    await expectWritesDenied(roomId, tokens.reader, 403, records);
    for (const path of [`/rooms/${roomId}/profile`, `/qft-replica/rooms/${roomId}/detail-modal`]) {
      const result = await request('GET', path, tokens.reader);
      expect(result.status, path).toBe(200);
      expect(result.data.followUps).toContainEqual(expect.objectContaining({ id: records.followUpId }));
      expect(result.data.memos).toContainEqual(expect.objectContaining({ id: records.memoId, isCompleted: false }));
    }
  });

  it.each([
    { actor: 'writer', label: '有 view 和 write 的普通岗位' },
    { actor: 'superManager', label: '没有单独授权的超级管理员' },
  ] as const)('$label：五个写接口均可操作', async ({ actor }) => {
    const token = tokens[actor];
    const { followUpId, memoId } = await createRecords(roomId, token);
    const update = await request('PATCH', `/rooms/${roomId}/memos/${memoId}`, token, completeMemo);
    expect(update.status).toBe(200);
    expect(update.data).toMatchObject({ id: memoId, isCompleted: true });
    expect((await request('DELETE', `/rooms/${roomId}/follow-ups/${followUpId}`, token)).status).toBe(204);
    expect((await request('DELETE', `/rooms/${roomId}/memos/${memoId}`, token)).status).toBe(204);
  });

  it('有 write 的门店岗位仍不能越店写入：五个接口均返回 404', async () => {
    const records = await createRecords(otherStoreRoomId, tokens.superManager);
    await expectWritesDenied(otherStoreRoomId, tokens.writer, 404, records);
  });

  describe('工作台待办（审核 R1）', () => {
    async function createMemo(targetRoomId: string, token: string) {
      const memo = await request('POST', `/rooms/${targetRoomId}/memos`, token, memoBody);
      expect(memo.status).toBe(201);
      expect(memo.data).toMatchObject({ ...memoBody, isCompleted: false });
      return memo.data.id as string;
    }

    function findMemo(id: string) {
      return prisma!.withTenant(companyId, (tx) => tx.roomMemoReminder.findUnique({ where: { id } }));
    }

    it.each([
      { label: '明确指定 MEMO', query: '?source=MEMO' },
      { label: '省略 source', query: '' },
    ])('同店仅 view（$label）：标记已读和删除均为 403，原备忘仍未完成', async ({ query }) => {
      const memoId = await createMemo(roomId, tokens.writer);
      const path = `/workbench/todos/${memoId}`;
      const original = await findMemo(memoId);
      expect(original).toMatchObject({ id: memoId, roomId, isCompleted: false, completedAt: null });

      const markRead = await request('POST', `${path}/read${query}`, tokens.reader);
      const remove = await request('DELETE', `${path}${query}`, tokens.reader);

      expect(markRead.status).toBe(403);
      expect(remove.status).toBe(403);
      expect(await findMemo(memoId)).toEqual(original);
    });

    it.each([
      { actor: 'writer', label: '有 write 的同店岗位' },
      { actor: 'superManager', label: '没有单独授权的超级管理员' },
    ] as const)('$label：可标记已读并删除房源备忘', async ({ actor }) => {
      const token = tokens[actor];
      const memoId = await createMemo(roomId, token);
      const path = `/workbench/todos/${memoId}`;

      expect(await request('POST', `${path}/read?source=MEMO`, token))
        .toEqual({ status: 200, data: { updated: true, source: 'MEMO' } });
      expect(await findMemo(memoId)).toMatchObject({ isCompleted: true, completedAt: expect.any(Date) });
      expect(await request('DELETE', `${path}?source=MEMO`, token))
        .toEqual({ status: 200, data: { deleted: true, source: 'MEMO' } });
      expect(await findMemo(memoId)).toBeNull();
    });

    it('有 write 的门店岗位对跨店备忘标记已读和删除仍为 404', async () => {
      const memoId = await createMemo(otherStoreRoomId, tokens.superManager);
      const path = `/workbench/todos/${memoId}`;

      expect((await request('POST', `${path}/read?source=MEMO`, tokens.writer)).status).toBe(404);
      expect((await request('DELETE', `${path}?source=MEMO`, tokens.writer)).status).toBe(404);
      expect(await findMemo(memoId)).toMatchObject({ isCompleted: false, completedAt: null });
    });

    it('仅 view 的岗位仍可标记和删除发给自己的风控提醒', async () => {
      const profile = await request('GET', '/auth/me', tokens.reader);
      expect(profile.status).toBe(200);
      const alert = await prisma!.withTenant(companyId, (tx) => tx.auditTodoAlert.create({
        data: {
          companyId,
          targetMemberId: profile.data.memberId as string,
          alertType: 'TEST',
          entityType: 'Room',
          entityId: roomId,
          summaryText: `测试-勿用 风控提醒 ${tag}`,
        },
      }));
      const path = `/workbench/todos/${alert.id}`;

      try {
        expect(await request('POST', `${path}/read?source=ALERT`, tokens.reader))
          .toEqual({ status: 200, data: { updated: true, source: 'ALERT' } });
        const acknowledged = await prisma!.withTenant(companyId, (tx) =>
          tx.auditTodoAlert.findUnique({ where: { id: alert.id } }),
        );
        expect(acknowledged).toMatchObject({ isAcknowledged: true, acknowledgedById: profile.data.memberId });
        expect(await request('DELETE', `${path}?source=ALERT`, tokens.reader))
          .toEqual({ status: 200, data: { deleted: true, source: 'ALERT' } });
        expect(await prisma!.withTenant(companyId, (tx) =>
          tx.auditTodoAlert.findUnique({ where: { id: alert.id } }),
        )).toBeNull();
      } finally {
        await prisma!.withTenant(companyId, (tx) => tx.auditTodoAlert.deleteMany({ where: { id: alert.id } }));
      }
    });
  });
});

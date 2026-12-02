import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import { AUTH_CODES, type SwitchWorkContextRequest } from '@mengine/contracts';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { encryptPii, hashPassword, hmacBlindIndex, maskPhone } from '@mengine/domain-rules';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import type { WorkbenchService } from '../src/modules/operations/workbench.service';

type Todos = Awaited<ReturnType<WorkbenchService['getOverview']>>['todos'];
type Memo = { id: string; title: string };
type Actor = { token: string; memberId: string; unreadBefore: number };

describe('工作台待办备忘可见范围（#231）', () => {
  const companyId = DEMO_IDS.companyAlpha;
  const storeId = DEMO_IDS.storePudong;
  const tag = randomUUID().slice(0, 12);
  const prefix = `测试-勿用-231-${tag}`;
  const password = process.env.E2E_SEED_PASSWORD!;
  const userIds: string[] = [];
  const positionIds: string[] = [];
  const housingPermissions = [AUTH_CODES.LEASE_HOUSING_VIEW, AUTH_CODES.LEASE_HOUSING_WRITE];
  const alertTitle = `${prefix} 财务风控提醒`;
  let app: NestFastifyApplication | undefined;
  let prisma: TenantPrismaService | undefined;
  let finance: Actor;
  let storeWriter: Actor;
  let companyWriter: Actor;
  let superManager: Actor;
  let superCompanyUnreadBefore: number;
  let ownMemo: Memo;
  let reservedMemo: Memo;
  let otherMemo: Memo;
  let otherReadMemo: Memo;
  let alertId: string;

  async function request(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, token = '', body?: object) {
    const response = await app!.inject({
      method,
      url: `/api/v1${path}`,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      payload: body,
    });
    return { status: response.statusCode, data: response.body ? response.json().data : undefined };
  }

  async function getTodos(token: string, role: 'boss' | 'finance' = 'boss'): Promise<Todos> {
    const overview = await request('GET', `/workbench/overview?role=${role}`, token);
    expect(overview.status).toBe(200);
    return overview.data.todos;
  }

  async function switchContext(token: string, selection: SwitchWorkContextRequest) {
    const result = await request('PUT', '/auth/work-context', token, selection);
    expect(result.status).toBe(200);
    expect(result.data.context).toMatchObject({
      workScopeMode: selection.mode,
      currentWorkStoreId: selection.mode === 'STORE' ? selection.storeId : null,
    });
  }

  async function createActor(
    label: 'finance' | 'store' | 'company' | 'super',
    dataRange: 'COMPANY' | 'STORE',
    authCodes: string[],
    isSuperManager = false,
  ): Promise<Actor> {
    const fakePhone = `000${randomInt(100_000_000).toString().padStart(8, '0')}`;
    const displayName = `${prefix}-${label}`;
    const username = `test231-${tag}-${label}@example.invalid`;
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
      const permissions = await tx.platformPermissionCatalog.findMany({ where: { authCode: { in: authCodes } } });
      const position = await tx.positionRole.create({
        data: { companyId, roleCode: displayName, roleName: displayName, dataRange, isSuperManager },
      });
      if (permissions.length > 0) {
        await tx.positionPermission.createMany({
          data: permissions.map(({ id, authCode }) => ({ companyId, positionId: position.id, permissionId: id, authCode })),
        });
      }
      await tx.companyMember.create({
        data: { companyId, storeId, positionId: position.id, userId: user.id, userNumber: displayName, displayName },
      });
      return position.id;
    });
    positionIds.push(positionId);

    const login = await request('POST', '/auth/login', '', { account: username, password, companyId });
    expect(login.status).toBe(200);
    const token = login.data.tokens.accessToken as string;
    const profile = await request('GET', '/auth/me', token);
    expect(profile.status).toBe(200);
    expect(profile.data).toMatchObject({ dataRange, isSuperManager });
    expect([...profile.data.authCodes].sort()).toEqual([...authCodes].sort());
    await switchContext(token, { mode: 'STORE', storeId });
    const { unreadCount } = await getTodos(token, label === 'finance' ? 'finance' : 'boss');
    return { token, memberId: profile.data.memberId, unreadBefore: unreadCount };
  }

  function expectHidden(todos: Todos, ...memos: Memo[]) {
    const items = [...todos.unread, ...todos.read];
    for (const memo of memos) {
      expect(items.map(({ id }) => id)).not.toContain(memo.id);
      expect(items.map(({ title }) => title)).not.toContain(memo.title);
    }
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get<TenantPrismaService>(TenantPrismaService);
    finance = await createActor('finance', 'COMPANY', [AUTH_CODES.MODULE_HOME, AUTH_CODES.FINANCE_BILL_VIEW]);
    storeWriter = await createActor('store', 'STORE', housingPermissions);
    companyWriter = await createActor('company', 'COMPANY', housingPermissions);
    superManager = await createActor('super', 'STORE', [], true);
    await switchContext(superManager.token, { mode: 'COMPANY' });
    superCompanyUnreadBefore = (await getTodos(superManager.token)).unreadCount;
    await switchContext(superManager.token, { mode: 'STORE', storeId });

    await prisma.withTenant(companyId, async (tx) => {
      const remindAt = new Date('2026-12-31T10:00:00.000Z');
      const createMemo = (roomId: string, label: string, isCompleted = false) => tx.roomMemoReminder.create({
        data: {
          companyId, roomId, title: `${prefix} ${label}`, creatorName: prefix,
          remindAt, isCompleted, completedAt: isCompleted ? new Date() : null,
        },
        select: { id: true, title: true },
      });
      ownMemo = await createMemo(DEMO_IDS.roomAlphaJointA, '甲店可见房间');
      reservedMemo = await createMemo(DEMO_IDS.roomAlphaJointC, '甲店已定房间');
      otherMemo = await createMemo(DEMO_IDS.roomAlphaXuhuiLeased, '乙店未读');
      otherReadMemo = await createMemo(DEMO_IDS.roomAlphaXuhuiLeased, '乙店已读', true);
      const alert = await tx.auditTodoAlert.create({
        data: {
          companyId, targetMemberId: finance.memberId, alertType: prefix,
          entityType: 'Room', entityId: DEMO_IDS.roomAlphaXuhuiLeased, summaryText: alertTitle,
        },
      });
      alertId = alert.id;
    });
  });

  afterAll(async () => {
    try {
      if (prisma) {
        await prisma.withTenant(companyId, async (tx) => {
          await tx.auditTodoAlert.deleteMany({ where: { summaryText: alertTitle } });
          await tx.roomMemoReminder.deleteMany({ where: { creatorName: prefix } });
          await tx.companyMember.deleteMany({ where: { userId: { in: userIds } } });
          await tx.positionRole.deleteMany({ where: { id: { in: positionIds } } });
        });
        await prisma.runtime.userAccount.deleteMany({ where: { id: { in: userIds } } });
      }
    } finally {
      await app?.close();
    }
  });

  it('公司级财务岗位无房源查看权限：已读和未读均无备忘，原有风控提醒仍计入未读', async () => {
    const todos = await getTodos(finance.token, 'finance');
    expectHidden(todos, ownMemo, reservedMemo, otherMemo, otherReadMemo);
    expect([...todos.unread, ...todos.read].filter(({ source }) => source === 'MEMO')).toEqual([]);
    expect(todos.unread).toContainEqual(expect.objectContaining({ id: alertId, title: alertTitle, source: 'ALERT' }));
    expect(todos.unreadCount).toBe(finance.unreadBefore + 1);
  });

  it('甲店岗位有房源查看权限：只返回工作门店中符合房间可见条件的备忘', async () => {
    const todos = await getTodos(storeWriter.token);
    expect(todos.unread).toContainEqual(expect.objectContaining({ ...ownMemo, source: 'MEMO' }));
    expectHidden(todos, reservedMemo, otherMemo, otherReadMemo);
    expect(todos.unreadCount).toBe(storeWriter.unreadBefore + 1);
  });

  it('公司级岗位有房源查看权限：选中甲店时不返回乙店已读和未读备忘', async () => {
    const todos = await getTodos(companyWriter.token);
    expect(todos.unread).toEqual(expect.arrayContaining([
      expect.objectContaining({ ...ownMemo, source: 'MEMO' }),
      expect.objectContaining({ ...reservedMemo, source: 'MEMO' }),
    ]));
    expectHidden(todos, otherMemo, otherReadMemo);
    expect(todos.unreadCount).toBe(companyWriter.unreadBefore + 3); // 甲店两条未读备忘及一条风控提醒
  });

  it('超管按工作范围读取：选甲店只见甲店备忘，切换公司后可见乙店备忘', async () => {
    const storeTodos = await getTodos(superManager.token);
    expect(storeTodos.unread).toContainEqual(expect.objectContaining({ ...ownMemo, source: 'MEMO' }));
    expectHidden(storeTodos, otherMemo, otherReadMemo);
    expect(storeTodos.unreadCount).toBe(superManager.unreadBefore + 3);

    await switchContext(superManager.token, { mode: 'COMPANY' });
    const companyTodos = await getTodos(superManager.token);
    expect(companyTodos.unread).toContainEqual(expect.objectContaining({ ...otherMemo, source: 'MEMO' }));
    expect(companyTodos.read).toContainEqual(expect.objectContaining({ ...otherReadMemo, source: 'MEMO' }));
    expect(companyTodos.unreadCount).toBe(superCompanyUnreadBefore + 4);
  });

  it('有写权限的岗位仍无法标记或删除跨店、或同店不可见的房间备忘', async () => {
    for (const { token, memo } of [
      { token: companyWriter.token, memo: otherMemo },
      { token: storeWriter.token, memo: reservedMemo },
    ]) {
      const path = `/workbench/todos/${memo.id}`;
      expect((await request('POST', `${path}/read?source=MEMO`, token)).status).toBe(404);
      expect((await request('DELETE', `${path}?source=MEMO`, token)).status).toBe(404);
      const original = await prisma!.withTenant(companyId, (tx) => tx.roomMemoReminder.findUnique({ where: { id: memo.id } }));
      expect(original).toMatchObject({ ...memo, isCompleted: false, completedAt: null });
    }
  });
});

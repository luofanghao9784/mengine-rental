import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import {
  createMigratorPrismaClient, createRuntimePrismaClient, Prisma, runInTenantTx,
  type TenantTxClient,
} from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DomainHttpException } from '../src/common/http-envelope';
import type { TenantPrismaService } from '../src/common/tenant-prisma.service';
import {
  commitHousingFiling,
  ensureHousingFilingOnSign,
  isHousingFilingEnabled,
  type HousingFilingCommand,
} from '../src/modules/contract/contract-housing-filing';

const target = { companyId: DEMO_IDS.companyAlpha, contractId: DEMO_IDS.contractAlphaTenant1, operatorUserId: DEMO_IDS.userAdmin };
const key = { companyId: target.companyId, contractId: target.contractId };
const acceptDay = '2026-12-01';
const reviewDay = '2026-12-03';
const resubmitDay = '2026-12-05';
const enter = { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: acceptDay } satisfies HousingFilingCommand;
const otherContractId = DEMO_IDS.contractAlphaPendingBefore;
type TenantTransactions = Pick<TenantPrismaService, 'withTenant'>;
type Gate = NonNullable<Parameters<typeof commitHousingFiling>[1]['authorization']>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const allow: Gate = { async lockDependencies() {}, async revalidate() { return true; } };
const allowAt = (revalidate: Gate['revalidate']): Gate => ({ ...allow, revalidate });

async function lockContract(tx: TenantTxClient, id: string) {
  await tx.$queryRaw`SELECT id FROM public.contract_treaties WHERE company_id = ${target.companyId}::uuid AND id = ${id}::uuid FOR UPDATE`;
}

async function sessionSettings(tx: TenantTxClient) {
  const [settings] = await tx.$queryRaw<{ pid: number; timeout: string; company: string | null }[]>`
    SELECT pg_backend_pid() AS pid, current_setting('lock_timeout') AS timeout,
           nullif(current_setting('app.current_company_id', true), '') AS company`;
  if (!settings) throw new Error('缺少 PostgreSQL 会话设置');
  return settings;
}

async function backendId(tx: TenantTxClient) { return (await sessionSettings(tx)).pid; }

const pendingRow = { status: 'PENDING_ENTRY', version: 1, finalReviewResult: null, finalReviewReason: null };

function observed(transactions: TenantTransactions, errors: unknown[]): TenantTransactions {
  return {
    withTenant: (companyId, body, options) => transactions.withTenant(companyId, async tx => {
      try { return await body(tx); } catch (error) { errors.push(error); throw error; }
    }, options),
  };
}

function expectRetryable(error: unknown) {
  expect(error).toBeInstanceOf(DomainHttpException);
  if (!(error instanceof DomainHttpException)) throw new Error('没有收到业务异常');
  expect(error.getStatus()).toBe(503);
  expect(error.getResponse()).toStrictEqual({ code: 'HOUSING_FILING_RETRYABLE', message: '备案繁忙，本次未保存，请稍后手动重新提交', details: undefined });
  expect(error.retryAfterSeconds).toBeUndefined();
}

describe('住建备案事务核心（真实 PostgreSQL）', () => {
  let app: ReturnType<typeof createRuntimePrismaClient>;
  let peer: ReturnType<typeof createRuntimePrismaClient>;
  let migrator: ReturnType<typeof createMigratorPrismaClient>;
  let primary: TenantTransactions;
  let secondary: TenantTransactions;

  function on(client: typeof app): TenantTransactions {
    return { withTenant: (companyId, body, options) => runInTenantTx(client, companyId, body, options) };
  }

  function write(command: HousingFilingCommand, authorization: Gate = allow, db = primary) {
    return commitHousingFiling(db, { ...target, command, authorization });
  }

  async function snapshot() {
    return primary.withTenant(target.companyId, async tx => ({
      row: await tx.contractHousingFiling.findUniqueOrThrow({ where: { companyId_contractId: key } }),
      events: await tx.contractHousingFilingEvent.findMany({ where: key, orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] }),
    }));
  }

  async function waitForBlock(waitingPid: number, blockingPid: number) {
    const deadline = performance.now() + 2_500;
    for (;;) {
      const [row] = await migrator.$queryRaw<{ blocked: boolean }[]>`
        SELECT ${blockingPid}::int = ANY(pg_blocking_pids(${waitingPid}::int)) AS blocked`;
      if (row?.blocked) return;
      if (performance.now() >= deadline) throw new Error('未观察到预期的 PostgreSQL 锁等待');
      await wait(10);
    }
  }

  beforeAll(() => {
    const url = new URL(process.env.DATABASE_URL ?? '');
    url.searchParams.set('connection_limit', '1');
    app = createRuntimePrismaClient(url.href);
    peer = createRuntimePrismaClient(url.href);
    const migrationUrl = process.env.MIGRATOR_DATABASE_URL;
    if (!migrationUrl) throw new Error('死锁测试需要隔离库的 MIGRATOR_DATABASE_URL');
    migrator = createMigratorPrismaClient(migrationUrl);
    primary = on(app);
    secondary = on(peer);
  });

  afterAll(async () => { await Promise.all([app?.$disconnect(), peer?.$disconnect(), migrator?.$disconnect()]); });

  beforeEach(async () => {
    await primary.withTenant(target.companyId, tx => tx.contractHousingFiling.create({ data: key }));
  });

  afterEach(async () => {
    await primary.withTenant(target.companyId, tx => tx.contractHousingFiling.delete({ where: { companyId_contractId: key } }));
  });

  it('同版本独立事务恰一胜一负，状态、版本和流水只推进一次', async () => {
    const start = deferred<void>();
    const pids = new Set<number>();
    const gate = allowAt(async tx => {
      pids.add(await backendId(tx));
      if (pids.size === 2) start.resolve();
      await start.promise;
      return true;
    });
    const settled = await Promise.allSettled([write(enter, gate), write(enter, gate, secondary)]);
    expect(pids.size).toBe(2);
    expect(settled.filter(x => x.status === 'fulfilled')).toEqual([{ status: 'fulfilled', value: { status: 'ENTERED', version: 2 } }]);
    expect(settled.filter(x => x.status === 'rejected')).toMatchObject([{ reason: { errorCode: 'VERSION_CONFLICT' } }]);
    expect(await snapshot()).toMatchObject({
      row: { status: 'ENTERED', version: 2 },
      events: [{ companyId: target.companyId, operatorUserId: target.operatorUserId, fromStatus: 'PENDING_ENTRY', toStatus: 'ENTERED' }],
    });
  });

  it('数据库拒插流水时回滚备案更新，不吞掉真实外键错误', async () => {
    await write(enter);
    const before = await snapshot();
    const invalidActor = randomUUID();
    await expect(commitHousingFiling(primary, {
      ...target, operatorUserId: invalidActor, command: { action: 'SUBMIT_FINAL_REVIEW', expectedVersion: 2 }, authorization: allow,
    })).rejects.toMatchObject({ code: 'P2010', meta: { code: '23503' } });
    expect(await snapshot()).toEqual(before);
  });

  it('有效版本和动作推进一次；旧请求、跳步、重复动作都不修改旧流水', async () => {
    await write(enter);
    const before = await snapshot();
    expect(before.events).toHaveLength(1);
    let authorizations = 0;
    const count = allowAt(async () => { authorizations++; return true; });
    await expect(write({ action: 'SUBMIT_FINAL_REVIEW', expectedVersion: 1 }, count)).rejects.toMatchObject({ errorCode: 'VERSION_CONFLICT' });
    expect(authorizations).toBe(1);
    for (const action of ['MARK_ENTERED', 'REJECT_FINAL_REVIEW', 'RESUBMIT_MATERIALS'] as const) {
      await expect(write({ action, expectedVersion: 2, acceptedOn: acceptDay, finalReviewedOn: reviewDay })).rejects.toMatchObject({ errorCode: 'HOUSING_FILING_INVALID_TRANSITION' });
    }
    expect(await snapshot()).toEqual(before);
    await expect(write({ action: 'SUBMIT_FINAL_REVIEW', expectedVersion: 2 })).resolves.toStrictEqual({ status: 'FINAL_REVIEW', version: 3 });
    const after = await snapshot();
    expect(after.events).toHaveLength(2);
    expect(after.events).toContainEqual(before.events[0]);
    expect(after.events).toContainEqual(expect.objectContaining({ fromStatus: 'ENTERED', toStatus: 'FINAL_REVIEW', occurredAt: expect.any(Date) }));
  });

  it('只接受显式补材料重报；保留原拒绝流水；记录解除不自动改合同', async () => {
    const contract = () => primary.withTenant(target.companyId, tx => tx.contractTreaty.findUniqueOrThrow({ where: { id: target.contractId } }));
    const unchangedContract = await contract();
    await write(enter);
    await write({ action: 'SUBMIT_FINAL_REVIEW', expectedVersion: 2 });
    await write({ action: 'REJECT_FINAL_REVIEW', expectedVersion: 3, finalReviewedOn: reviewDay, reason: '测试-勿用 材料待补' });
    const rejected = await snapshot();
    expect(rejected.row).toMatchObject({ status: 'FINAL_REJECTED', finalReviewResult: null, finalReviewReason: '测试-勿用 材料待补', version: 4 });
    await expect(write({ action: 'MARK_ENTERED', expectedVersion: 4, acceptedOn: acceptDay })).rejects.toMatchObject({ errorCode: 'HOUSING_FILING_INVALID_TRANSITION' });
    expect(await snapshot()).toEqual(rejected);
    await write({ action: 'RESUBMIT_MATERIALS', expectedVersion: 4, acceptedOn: resubmitDay });
    const resubmitted = await snapshot();
    expect(resubmitted.row).toMatchObject({ status: 'ENTERED', finalReviewResult: null, finalReviewReason: null, version: 5 });
    expect(resubmitted.events).toContainEqual(expect.objectContaining({ fromStatus: 'FINAL_REJECTED', toStatus: 'ENTERED', finalReviewResult: 'RESUBMIT_MATERIALS' }));
    expect(resubmitted.events).toContainEqual(expect.objectContaining({ toStatus: 'FINAL_REJECTED', note: '测试-勿用 材料待补' }));
    await write({ action: 'SUBMIT_FINAL_REVIEW', expectedVersion: 5 });
    await write({ action: 'REJECT_FINAL_REVIEW', expectedVersion: 6, finalReviewedOn: resubmitDay });
    await write({ action: 'TERMINATE_CONTRACT', expectedVersion: 7 });
    const terminated = await snapshot();
    expect(terminated.row).toMatchObject({ acceptedOn: new Date(resubmitDay), finalReviewedOn: new Date(resubmitDay) });
    expect(terminated.events).toContainEqual(expect.objectContaining({ finalReviewResult: 'TERMINATE_CONTRACT',
      acceptedOn: new Date(resubmitDay), finalReviewedOn: new Date(resubmitDay) }));
    expect(terminated.row).toMatchObject({ status: 'FINAL_REJECTED', finalReviewResult: 'TERMINATE_CONTRACT', version: 8 });
    expect(terminated.events).toHaveLength(7);
    expect(terminated.events).toContainEqual(expect.objectContaining({ fromStatus: 'FINAL_REJECTED', toStatus: 'FINAL_REJECTED', finalReviewResult: 'TERMINATE_CONTRACT' }));
    await expect(write({ action: 'RESUBMIT_MATERIALS', expectedVersion: 8, acceptedOn: resubmitDay })).rejects.toMatchObject({ errorCode: 'HOUSING_FILING_INVALID_TRANSITION' });
    expect(await snapshot()).toEqual(terminated);
    expect(await contract()).toEqual(unchangedContract);
  });

  it('上海跨日接受当天；缺失、非法、未来日期和倒置终审日期均零写入', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-06T16:05:00Z'));
    try {
      const pending = await snapshot();
      const missing = { ...enter };
      Reflect.deleteProperty(missing, 'acceptedOn');
      for (const command of [missing, ...['2026-2-03', '2026-02-30', '2026-12-07T00:00:00Z', '2026-12-08'].map(acceptedOn => ({ ...enter, acceptedOn }))]) {
        await expect(write(command)).rejects.toMatchObject({ errorCode: 'VALIDATION_ERROR' });
        expect(await snapshot()).toStrictEqual(pending);
      }
      await write({ ...enter, acceptedOn: '2026-12-07' });
      await write({ action: 'SUBMIT_FINAL_REVIEW', expectedVersion: 2 });
      const before = await snapshot();
      for (const action of ['MARK_FILED', 'REJECT_FINAL_REVIEW'] as const) {
        const command = { action, expectedVersion: 3, finalReviewedOn: '2026-12-07' };
        const missing = { ...command };
        Reflect.deleteProperty(missing, 'finalReviewedOn');
        for (const invalid of [missing, { ...command, finalReviewedOn: '2026-12-06' }]) {
          await expect(write(invalid)).rejects.toMatchObject({ errorCode: 'VALIDATION_ERROR' });
          expect(await snapshot()).toStrictEqual(before);
        }
      }
      await write({ action: 'MARK_FILED', expectedVersion: 3, finalReviewedOn: '2026-12-07' });
      const filed = await snapshot();
      expect(filed.row).toMatchObject({ status: 'FILED', version: 4, filedAt: expect.any(Date),
        acceptedOn: new Date('2026-12-07'), finalReviewedOn: new Date('2026-12-07') });
      expect(filed.events).toHaveLength(3);
      const event = filed.events.find(item => item.toStatus === 'FILED');
      expect(event).toMatchObject({ acceptedOn: new Date('2026-12-07'), finalReviewedOn: new Date('2026-12-07'), occurredAt: filed.row.filedAt });
    } finally { vi.useRealTimers(); }
  });

  it('按流水 ID 回读旧日期和原因；重报写新受理日并清空终审数据', async () => {
    await write(enter);
    await write({ action: 'SUBMIT_FINAL_REVIEW', expectedVersion: 2 });
    await write({ action: 'REJECT_FINAL_REVIEW', expectedVersion: 3, finalReviewedOn: reviewDay, reason: '测试-勿用 驳回原因' });
    const before = await snapshot();
    const entered = before.events.find(event => event.toStatus === 'ENTERED');
    const rejected = before.events.find(event => event.toStatus === 'FINAL_REJECTED');
    if (!entered || !rejected) throw new Error('缺少原录入或终审驳回流水');
    await write({ action: 'RESUBMIT_MATERIALS', expectedVersion: 4, acceptedOn: resubmitDay });
    const after = await snapshot();
    const resubmitted = after.events.find(event => event.finalReviewResult === 'RESUBMIT_MATERIALS');
    if (!resubmitted) throw new Error('缺少重报流水');
    const readEvent = (id: string) => primary.withTenant(target.companyId,
      tx => tx.contractHousingFilingEvent.findUniqueOrThrow({ where: { id } }));
    expect(await readEvent(entered.id)).toMatchObject({ acceptedOn: new Date(acceptDay), finalReviewedOn: null });
    expect(await readEvent(rejected.id)).toMatchObject({ acceptedOn: new Date(acceptDay), finalReviewedOn: new Date(reviewDay), note: '测试-勿用 驳回原因' });
    expect(await readEvent(resubmitted.id)).toMatchObject({ acceptedOn: new Date(resubmitDay), finalReviewedOn: null });
    expect(after.row).toMatchObject({ acceptedOn: new Date(resubmitDay), finalReviewedOn: null, finalReviewResult: null, finalReviewReason: null, version: 5 });
    expect(after.events).toHaveLength(4);
  });

  it('无校验或最终授权拒绝时，不因版本与状态不同而返回冲突', async () => {
    const before = await snapshot();
    const stale = { action: 'SUBMIT_FINAL_REVIEW', expectedVersion: 2 } satisfies HousingFilingCommand;
    await expect(commitHousingFiling(primary, { ...target, command: stale })).rejects.toMatchObject({ errorCode: 'NOT_FOUND' });
    await expect(write(stale, allowAt(async () => false))).rejects.toMatchObject({ errorCode: 'NOT_FOUND' });
    expect(await snapshot()).toEqual(before);
  });

  it('真实 55P03 只等一次，回滚后局部设置不残留；释放锁后可显式重提', async () => {
    const before = await snapshot();
    const settings = () => app.$transaction(sessionSettings);
    const initial = await settings();
    const raw: unknown[] = [];
    const hold = deferred<void>();
    const locked = deferred<void>();
    const holder = secondary.withTenant(target.companyId, async tx => {
      await lockContract(tx, target.contractId);
      locked.resolve();
      await hold.promise;
    });
    try {
      await Promise.race([locked.promise, holder]);
      const start = performance.now();
      const result = await write(enter, {
        ...allow, async lockDependencies(tx) {
          expect(await sessionSettings(tx)).toEqual({ pid: initial.pid, timeout: '500ms', company: target.companyId });
        },
      }, observed(primary, raw)).catch((error: unknown) => error);
      expect(performance.now() - start).toBeLessThan(2_500);
      expect(raw).toMatchObject([{ code: 'P2010', meta: { code: '55P03' } }]);
      expectRetryable(result);
      expect(await snapshot()).toEqual(before);
    } finally { hold.resolve(); await holder; }
    expect(await settings()).toEqual(initial);
    await expect(write(enter, allowAt(async tx => (await sessionSettings(tx)).pid === initial.pid))).resolves.toStrictEqual({ status: 'ENTERED', version: 2 });
    expect((await snapshot()).events).toHaveLength(1);
  });

  it('真实 40P01（而非 55P03）让数据库中止整笔事务', async () => {
    const before = await snapshot();
    const raw: unknown[] = [];
    const victimReady = deferred<number>();
    const peerReady = deferred<number>();
    const startPeerWait = deferred<void>();
    // 仅本事务把死锁检测提前至 500ms 锁预算内；不修改角色、数据库或集群设置。
    const withDeadlockDetection: TenantTransactions = {
      withTenant: (companyId, body, options) => runInTenantTx(migrator, companyId, async tx => {
        await tx.$executeRaw`SET LOCAL deadlock_timeout = '20ms'`;
        await tx.$executeRaw`SET LOCAL ROLE mengine_app`;
        return body(tx);
      }, options),
    };
    const holder = secondary.withTenant(target.companyId, async tx => {
      await lockContract(tx, target.contractId);
      peerReady.resolve(await backendId(tx));
      await startPeerWait.promise;
      await lockContract(tx, otherContractId);
    });
    const victim = write(enter, {
      ...allow, async lockDependencies(tx) {
        await lockContract(tx, otherContractId);
        // 同一事务中先作可回滚的写入，证明 40P01 不只是空事务退出。
        await tx.contractHousingFiling.update({ where: { companyId_contractId: key }, data: { version: 9 } });
        victimReady.resolve(await backendId(tx));
        const peerPid = await peerReady.promise;
        startPeerWait.resolve();
        await waitForBlock(peerPid, await victimReady.promise);
      },
    }, observed(withDeadlockDetection, raw)).catch((error: unknown) => error);
    try {
      expectRetryable(await victim);
      expect(raw).toMatchObject([{ code: 'P2010', meta: { code: '40P01' } }]);
    } finally { startPeerWait.resolve(); await holder; }
    expect(await snapshot()).toEqual(before);
  });

  it('不把无可信 SQLSTATE 的 P2034 或提交后应答丢失标为可重提', async () => {
    const synthetic = new Prisma.PrismaClientKnownRequestError('测试-勿用 无底层原因', { code: 'P2034', clientVersion: Prisma.prismaVersion.client });
    const before = await snapshot();
    expect(before.row).toMatchObject(pendingRow);
    await expect(write(enter, allowAt(async () => { throw synthetic; }))).rejects.toBe(synthetic);
    expect(await snapshot()).toEqual(before);
    const unknown = new Error('测试-勿用 提交应答丢失');
    const loseResponse: TenantTransactions = {
      async withTenant(companyId, body, options) {
        await primary.withTenant(companyId, body, options);
        throw unknown;
      },
    };
    await expect(write(enter, allow, loseResponse)).rejects.toBe(unknown);
    expect(await snapshot()).toMatchObject({ row: { status: 'ENTERED', version: 2 }, events: [{ toStatus: 'ENTERED' }] });
  });

  describe('真签初始建档', () => {
    const signKey = { companyId: target.companyId, contractId: otherContractId };

    async function setFlag(valueType: string, flagValue: string) {
      await primary.withTenant(target.companyId, (tx) =>
        tx.companyFeatureFlag.upsert({
          where: { companyId_flagKey: { companyId: target.companyId, flagKey: 'CONTRACT_HOUSING_FILING' } },
          create: { companyId: target.companyId, flagKey: 'CONTRACT_HOUSING_FILING', valueType, flagValue },
          update: { valueType, flagValue },
        }),
      );
    }

    async function signSnapshot() {
      return primary.withTenant(target.companyId, async (tx) => ({
        filing: await tx.contractHousingFiling.findUnique({ where: { companyId_contractId: signKey } }),
        events: await tx.contractHousingFilingEvent.count({ where: signKey }),
      }));
    }

    async function clear() {
      await primary.withTenant(target.companyId, async (tx) => {
        await tx.contractHousingFiling.deleteMany({ where: signKey });
        await tx.companyFeatureFlag.deleteMany({
          where: { companyId: target.companyId, flagKey: 'CONTRACT_HOUSING_FILING' },
        });
      });
    }

    beforeEach(clear);
    afterEach(clear);

    it('开关开：首次建档为待录入且不写流水；重复调用不覆写、不增流水', async () => {
      await setFlag('BOOLEAN', 'ON');
      expect(await primary.withTenant(target.companyId, (tx) =>
        isHousingFilingEnabled(tx, target.companyId))).toBe(true);

      const first = await primary.withTenant(target.companyId, (tx) =>
        ensureHousingFilingOnSign(tx, { companyId: target.companyId, contractId: otherContractId }));
      expect(first).toBe(true);
      const afterFirst = await signSnapshot();
      expect(afterFirst.filing).toMatchObject({ status: 'PENDING_ENTRY', version: 1, acceptedOn: null, finalReviewedOn: null });
      expect(afterFirst.events).toBe(0);

      const second = await primary.withTenant(target.companyId, (tx) =>
        ensureHousingFilingOnSign(tx, { companyId: target.companyId, contractId: otherContractId }));
      expect(second).toBe(false);
      expect(await signSnapshot()).toEqual(afterFirst);
    });

    it('开关缺失、OFF 或异常值不建档', async () => {
      for (const [valueType, flagValue] of [['BOOLEAN', 'OFF'], ['STRING', 'ON'], ['BOOLEAN', 'on'], ['BOOLEAN', 'YES']] as const) {
        await setFlag(valueType, flagValue);
        expect(await primary.withTenant(target.companyId, (tx) =>
          ensureHousingFilingOnSign(tx, { companyId: target.companyId, contractId: otherContractId }))).toBe(false);
        expect((await signSnapshot()).filing).toBeNull();
      }
      await primary.withTenant(target.companyId, (tx) =>
        tx.companyFeatureFlag.deleteMany({ where: { companyId: target.companyId, flagKey: 'CONTRACT_HOUSING_FILING' } }));
      expect(await primary.withTenant(target.companyId, (tx) =>
        ensureHousingFilingOnSign(tx, { companyId: target.companyId, contractId: otherContractId }))).toBe(false);
      expect((await signSnapshot()).filing).toBeNull();
    });
  });
});

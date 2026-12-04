import { randomUUID } from 'node:crypto';
import { buildDefaultPositionCorePermissions } from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import { REDACTED_MONEY } from '@mengine/domain-rules';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_VISIBLE_RANGE } from '../src/common/auth.guards';
import type { TenantContext } from '../src/common/tenant.context';
import type { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { FinanceService } from '../src/modules/finance/finance.service';
import { WorkbenchService } from '../src/modules/operations/workbench.service';

const money = (value: string) => new Prisma.Decimal(value);
const prefix = '测试-勿用-';
const at = new Date('2032-01-01T12:00:00Z');

// 按实际 where 匹配，包括费用分摊、可见原单关系和工作店交集。
function matches(row: unknown, where: unknown): boolean {
  if (where === null || typeof where !== 'object') return row === where;
  if ('path' in where && Array.isArray(where.path)) {
    const field = where.path.reduce((obj, key) => obj?.[key], row);
    const { path: _path, ...condition } = where;
    return matches(field, condition);
  }
  return Object.entries(where).every(([key, value]) => {
    if (key === 'AND') return [value].flat().every(w => matches(row, w));
    if (key === 'OR') return value.some((w: unknown) => matches(row, w));
    if (key === 'NOT') return ![value].flat().some(w => matches(row, w));
    if (key === 'in') return value.includes(row);
    if (key === 'equals') return row === value;
    if (key === 'array_contains') return Array.isArray(row) && value.every((id: string) => row.includes(id));
    if (key === 'gte') return row instanceof Date && row >= value;
    if (key === 'not') return !matches(row, value);
    if (key === 'gt') return row instanceof Prisma.Decimal ? row.gt(value) : typeof row === 'string' && row > value;
    if (key === 'some') return Array.isArray(row) && row.some(r => matches(r, value));
    if (key === 'none') return Array.isArray(row) && !row.some(r => matches(r, value));
    if (!row || typeof row !== 'object') return false;
    return matches((row as Record<string, unknown>)[key], value);
  });
}

function fixture(range: TenantContext['dataRange'] = 'GROUP') {
  const companyId = randomUUID(), storeId = randomUUID(), otherStore = randomUUID(), cityId = randomUUID();
  const tenant: TenantContext = {
    companyId, storeId, cityId, memberId: randomUUID(), groupId: randomUUID(), positionId: randomUUID(),
    userId: randomUUID(), sessionId: randomUUID(), requestId: randomUUID(), displayName: `${prefix}员工`, phoneMasked: '',
    isSuperManager: false, dataRange: range, authCodes: [], primaryVisibleStoreIds: [storeId, otherStore],
    fieldMaskingConfig: { viewHouseJoePrice: true, viewHouseDepositMoney: false, viewLeasePrice: true },
    visibleRangePolicy: { ...DEFAULT_VISIBLE_RANGE, primaryScopeMode: 'ALL' },
    workContextOptions: { canSelectCompany: range === 'COMPANY', canSelectCity: false,
      context: { workScopeMode: 'STORE', currentWorkStoreId: storeId, currentWorkCityId: cityId },
      stores: [storeId, otherStore].map(id => ({ id, cityId, cityName: `${prefix}市`, storeName: `${prefix}店` })) },
  };
  const housingId = randomUUID();
  const bill = {
    id: randomUUID(), companyId, storeId, billTerm: '第1期', billStatus: 'PARTIAL', isInvalid: false, deletedAt: null,
    sourceType: 'CONTRACT_CYCLE', tradeDirection: 'PAYABLE', counterpartyType: 'LANDLORD', items: [], tradeDate: at,
    realAmount: money('20.00'), receivableAmount: money('100.00'), debtAmount: money('80.00'),
    housingId, roomId: null, room: null,
    salesmanMemberId: String(randomUUID()), housing: { id: housingId, companyId, storeId: String(storeId), groupId: tenant.groupId,
      deletedAt: null, businessType: 'WHOLE' },
  };
  const otherHousingId = randomUUID();
  const unrelated = { ...bill, id: randomUUID(), housingId: otherHousingId, housing: { ...bill.housing, id: otherHousingId, groupId: randomUUID() } };
  let sequence = 0;
  function flow(amount: string) {
    return { id: `11111111-1111-4111-8111-${String(++sequence).padStart(12, '0')}`, companyId, storeId,
      transactionAt: at, tradeDirection: 'PAYABLE', natureCode: 'NORMAL', isReversed: false, reversedFromFlowId: null as string | null,
      allocations: [] as { bill: typeof bill }[], _count: { allocations: 0 }, tradeAmount: money(amount), companyServiceFee: money('0'),
      auditorMemberId: null as string | null, reviewerMemberId: null, cashierMemberId: null, finalAuditorMemberId: null };
  }
  function voucher(f: ReturnType<typeof flow>, b: typeof bill) {
    return { companyId: String(companyId), entityType: 'FinanceFlowRecord', actionCode: 'LANDLORD_STAGE_SETTLED', entityId: f.id,
      afterState: { billId: String(b.id), tradeDirection: 'PAYABLE' }, deltaAmount: f.tradeAmount.plus(f.companyServiceFee),
      actorMemberId: b === unrelated ? tenant.memberId : bill.salesmanMemberId };
  }
  const flows: ReturnType<typeof flow>[] = [], logs: ReturnType<typeof voucher>[] = [];
  const settlements: { companyId: string; entityType: string; entityId: string; actionCode: string;
    afterState: { flowId: string }; deltaAmount: Prisma.Decimal; createdAt: Date }[] = [];
  const transfers: { id: string; companyId: string; aggregateType: string; aggregateId: string; eventType: string;
    payload: { housingIds: string[]; roomIds: string[]; newStoreId: string; newGroupId: string | null }; createdAt: Date }[] = [];
  const transferLogs: { id: string; companyId: string; entityType: string; entityId: string; actionCode: string; createdAt: Date;
    afterState: { transferType: number; beforeStoreId: string; afterStoreId: string; afterGroupId: string | null;
      transferredHousingCount: number; transferredRoomCount: number } }[] = [];
  const transactionPairs: { eventId: string; auditId: string }[] = [];
  function pay(amount = '20.00', b = bill) {
    const f = flow(amount);
    f.storeId = b.storeId;
    flows.push(f);
    logs.push(voucher(f, b));
    settlements.push({ companyId, entityType: 'FinanceBill', entityId: b.id, actionCode: 'BILL_SETTLED',
      afterState: { flowId: f.id }, deltaAmount: f.tradeAmount, createdAt: at });
    return f;
  }
  function transfer(b = bill, toStore = otherStore) {
    const beforeStoreId = b.storeId;
    if (b.billStatus !== 'SETTLED') b.storeId = toStore;
    b.housing.storeId = toStore;
    b.housing.groupId = null;
    const time = at.getTime() + (transfers.length + 1) * 1000;
    transfers.push({ id: randomUUID(), companyId, aggregateType: 'StoreFront', aggregateId: toStore, eventType: 'housing.store_transferred',
      payload: { housingIds: [b.housingId], roomIds: [], newStoreId: toStore, newGroupId: null }, createdAt: new Date(time) });
    transferLogs.push({ id: randomUUID(), companyId, entityType: 'StoreFront', entityId: toStore, actionCode: 'HOUSING_TRANSFER_STORE',
      createdAt: new Date(time - 1), afterState: { transferType: 1, beforeStoreId, afterStoreId: toStore,
        afterGroupId: null, transferredHousingCount: 1, transferredRoomCount: 0 } });
    transactionPairs.push({ eventId: transfers.at(-1)!.id, auditId: transferLogs.at(-1)!.id });
  }
  function view(store: string | null) {
    tenant.workContextOptions!.context = { workScopeMode: store ? 'STORE' : 'COMPANY',
      currentWorkStoreId: store, currentWorkCityId: store ? cityId : null };
  }
  function reverse(f: ReturnType<typeof flow>) {
    f.isReversed = true;
    flows.push({ ...flow(f.tradeAmount.toFixed(2)), natureCode: 'REVERSAL', reversedFromFlowId: f.id });
  }
  const rows = (where: unknown) => flows.filter(f => matches(f, where));
  const empty = { findMany: async () => [] };
  const tx = {
    room: empty, housing: empty, contractTreaty: empty, smartDevice: empty, repairWorkOrder: empty, approvalInstance: empty,
    auditTodoAlert: empty, roomMemoReminder: empty, reserveHousing: empty, reserveCustomer: empty, weChatComplain: empty,
    wechatHouseListing: empty, systemAnnouncement: empty, companyMember: empty, roomDeliveryAsset: empty,
    userViewPreference: { findFirst: async () => null }, businessRuleConfig: { findFirst: async () => null },
    positionRole: { findFirst: async () => ({ corePermissions: buildDefaultPositionCorePermissions(true) }) },
    financeBill: { findMany: async ({ where }: Prisma.FinanceBillFindManyArgs) => [bill, unrelated].filter(b => matches(b, where)) },
    financialAuditLog: { findMany: async ({ where }: Prisma.FinancialAuditLogFindManyArgs) =>
      [...logs, ...settlements, ...transferLogs].filter(l => matches(l, where)) },
    domainOutboxEvent: { findMany: async ({ where }: Prisma.DomainOutboxEventFindManyArgs) => transfers.filter(e => matches(e, where)) },
    financeFlowRecord: {
      findMany: async ({ where, take, cursor, skip = 0 }: Prisma.FinanceFlowRecordFindManyArgs) => {
        const ordered = rows(where).sort((a, b) => a.id.localeCompare(b.id));
        const start = (cursor ? ordered.findIndex(f => f.id === cursor.id) : 0) + skip;
        return ordered.slice(start, take === undefined ? undefined : start + take);
      },
      groupBy: async ({ where }: Prisma.FinanceFlowRecordGroupByArgs) => ['RECEIVABLE', 'PAYABLE'].flatMap(tradeDirection => {
        const side = rows(where).filter(f => f.tradeDirection === tradeDirection);
        return side.length ? [{ tradeDirection, _sum: { tradeAmount: side.reduce((a, f) => a.plus(f.tradeAmount), money('0')) },
          _count: { _all: side.length } }] : [];
      }),
    },
    $queryRaw: vi.fn(async (query: Prisma.Sql) => {
      if (query.text.includes('a.xmin = e.xmin')) return transactionPairs.filter(pair =>
        query.values.includes(companyId) && query.values.includes(pair.eventId));
      expect(query.text).toContain('ORDER BY f.transaction_at DESC, f.id ASC LIMIT');
      const selected = flows.filter(f => query.values.includes(f.companyId) && query.values.includes(f.storeId) &&
        f.tradeDirection === 'PAYABLE' && f.natureCode === 'NORMAL' && !f.isReversed && !f.reversedFromFlowId &&
        !f.allocations.length && logs.some(l => l.companyId === f.companyId && l.entityId === f.id));
      const from = selected.findIndex(f => f.id === query.values.at(-2)) + 1;
      return selected.slice(from, from + Number(query.values.at(-1))).map(f => ({ id: f.id, at: at.toISOString() }));
    }),
  };
  const withTenant = vi.fn((id: string, read: (t: typeof tx) => unknown) => {
    expect(id).toBe(companyId);
    return read(tx);
  });
  const prisma = { withTenant } as unknown as TenantPrismaService;
  const service = new WorkbenchService(prisma, new FinanceService(prisma));
  async function check(expense: string, count: number, income = '0.00') {
    const { flowStats, profitStats } = (await service.getOverview(tenant)).financeAnalytics;
    const net = [expense, income].includes(REDACTED_MONEY) ? REDACTED_MONEY : money(income).minus(expense).toFixed(2);
    expect({ flowStats, profitStats }).toEqual({
      flowStats: { totalCount: count, incomeAmount: income, payoutAmount: expense, netFlowAmount: net },
      profitStats: { totalIncome: income, totalExpense: expense, netProfit: net },
    });
  }
  return { check, tenant, otherStore, bill, unrelated, flow, flows, pay, reverse, logs, voucher, tx, withTenant,
    transfer, transfers, transferLogs, transactionPairs, view };
}

describe('无库：工作台的有效原付款', () => {
  it('部分付 20 后转店：原店与公司保留一笔，转入店不增加', async () => {
    const f = fixture('COMPANY');
    const first = f.pay();
    await f.check('20.00', 1);
    f.transfer();
    await f.check('20.00', 1);
    f.view(f.otherStore);
    await f.check('0.00', 0);
    f.view(null);
    await f.check('20.00', 1);
    f.reverse(first);
    await f.check('0.00', 0);
  });
  it('转店后再付 80 结清：原店 20，新店 80，公司 100 共两笔', async () => {
    const f = fixture('COMPANY');
    const firstStore = f.bill.storeId;
    f.pay();
    f.transfer();
    f.pay('80.00');
    Object.assign(f.bill, { billStatus: 'SETTLED', realAmount: money('100'), debtAmount: money('0') });
    f.view(f.otherStore);
    await f.check('80.00', 1);
    f.view(f.tenant.storeId);
    await f.check('20.00', 1);
    f.view(null);
    await f.check('100.00', 2);
    // 房源再转回甲店时，已结清的单留在乙店，两笔历史付款的归属仍然不变。
    f.transfer(f.bill, firstStore);
    await f.check('100.00', 2);
    f.view(f.otherStore);
    await f.check('80.00', 1);
    f.view(f.tenant.storeId);
    await f.check('20.00', 1);
  });
  it('先付款后经中间店再次转移，每一跳都须有本房源的转出、转入依据', async () => {
    const f = fixture('COMPANY');
    f.pay();
    f.transfer();
    f.transfer(f.bill, randomUUID());
    await f.check('20.00', 1);
    f.transferLogs[1].afterState.beforeStoreId = randomUUID();
    await f.check('0.00', 0);
  });
  it('同一目标店同组同规模批次，转出店有歧义时须能核准同事务的转店审计', async () => {
    const f = fixture('COMPANY');
    f.pay();
    f.unrelated.storeId = randomUUID();
    f.transfer(f.unrelated);
    f.transfer();
    f.transferLogs[1].createdAt = f.transferLogs[0].createdAt;
    await f.check('20.00', 1);
    f.transactionPairs.length = 0;
    await f.check('0.00', 0);
  });
  it.each(['转的是另一套房', '凭据指向另一个已转店的单', '转店早于付款', '另一企业的转店记录',
    '仅有换组记录', '转出店不同', '无转出审计'] as const)(
    '%s：账单和房源当前都在新店，仍排除错误关联', async reason => {
      const f = fixture('COMPANY');
      f.pay();
      f.transfer();
      if (reason === '转的是另一套房') f.transfers[0].payload.housingIds = [f.unrelated.housingId];
      if (reason === '凭据指向另一个已转店的单') {
        f.transfer(f.unrelated);
        f.logs[0].afterState.billId = f.unrelated.id;
      }
      if (reason === '转店早于付款') f.transfers[0].createdAt = new Date(at.getTime() - 1000);
      if (reason === '另一企业的转店记录') f.transfers[0].companyId = randomUUID();
      if (reason === '仅有换组记录') Object.assign(f.transferLogs[0].afterState, { transferType: 2, beforeStoreId: f.otherStore });
      if (reason === '转出店不同') f.transferLogs[0].afterState.beforeStoreId = randomUUID();
      if (reason === '无转出审计') f.transferLogs.length = 0;
      for (const store of [f.tenant.storeId, f.otherStore, null]) {
        f.view(store);
        await f.check('0.00', 0);
      }
    });
  it('原店 GROUP：核实转店也须本人或允许组相关，不能靠审级或可选新店授权', async () => {
    const f = fixture();
    const first = f.pay();
    f.transfer();
    first.auditorMemberId = f.tenant.memberId;
    f.bill.housing.groupId = randomUUID();
    await f.check('0.00', 0);
    first.auditorMemberId = null;
    f.tenant.primaryVisibleStoreIds = [f.tenant.storeId];
    f.bill.salesmanMemberId = f.tenant.memberId;
    await f.check('20.00', 1);
    f.tenant.fieldMaskingConfig.viewHouseJoePrice = false;
    await f.check(REDACTED_MONEY, 1);
  });
  it.each(['GROUP', 'STORE', 'COMPANY'] as const)('%s：付20再冲、另单付20和80只冲后笔', async range => {
    const f = fixture(range);
    await f.check('0.00', 0);
    const a = f.pay();
    await f.check('20.00', 1);
    f.reverse(a);
    await f.check('0.00', 0);
    Object.assign(f.unrelated.housing, { groupId: f.tenant.groupId });
    f.pay('20.00', f.unrelated);
    await f.check('20.00', 1);
    const last = f.pay('80.00', f.unrelated);
    await f.check('100.00', 2);
    f.reverse(last);
    await f.check('20.00', 1);
    expect(f.withTenant).toHaveBeenLastCalledWith(f.tenant.companyId, expect.any(Function), { isolationLevel: 'RepeatableRead' });
  });
  it('同一原流、同一组，仅切换支出金额权；首期押金字段一直不可见', async () => {
    const f = fixture();
    const income = f.flow('80.00');
    Object.assign(income, { tradeDirection: 'RECEIVABLE', auditorMemberId: f.tenant.memberId });
    f.flows.push(income);
    await f.check('0.00', 1, '80.00');
    f.pay();
    await f.check('20.00', 2, '80.00');
    f.tenant.fieldMaskingConfig.viewHouseJoePrice = false;
    await f.check(REDACTED_MONEY, 2, '80.00');
    f.tenant.fieldMaskingConfig.viewHouseJoePrice = true;
    f.tenant.fieldMaskingConfig.viewLeasePrice = false;
    await f.check('20.00', 2, REDACTED_MONEY);
  });
  it('无支出金额权：零笔为空侧，出现有效支出则整侧和两净额遮蔽', async () => {
    const f = fixture();
    f.tenant.fieldMaskingConfig.viewHouseJoePrice = false;
    await f.check('0.00', 0);
    f.pay();
    await f.check(REDACTED_MONEY, 1);
  });
  it.each(['SELF', '无组 GROUP', 'STORE＋SELF_RELATED'] as const)('%s：仅本人相关原单可见', async scope => {
    const f = fixture(scope === 'SELF' ? 'SELF' : scope === '无组 GROUP' ? 'GROUP' : 'STORE');
    if (scope === '无组 GROUP') f.tenant.groupId = null;
    if (scope === 'STORE＋SELF_RELATED') f.tenant.visibleRangePolicy.primaryScopeMode = 'SELF_RELATED';
    f.pay();
    await f.check('0.00', 0);
    Object.assign(f.bill, { helperMemberId: f.tenant.memberId });
    await f.check('20.00', 1);
    f.tenant.workContextOptions!.context.currentWorkStoreId = f.otherStore;
    await f.check('0.00', 0);
  });
  it('他组单即使本人记日志并命中审级也不能计；整店计入，切店排除', async () => {
    const f = fixture();
    f.pay('20.00', f.unrelated).auditorMemberId = f.tenant.memberId;
    await f.check('0.00', 0);
    f.tenant.dataRange = 'STORE';
    await f.check('20.00', 1);
    f.tenant.workContextOptions!.context.currentWorkStoreId = f.otherStore;
    await f.check('0.00', 0);
  });
  it('普通分摊与无证旧审级保持，凭据按毛额核验但只加实付，双命中只计一次', async () => {
    const f = fixture();
    const old = f.flow('80.00');
    old.allocations.push({ bill: f.bill });
    old._count.allocations = 1;
    f.flows.push(old);
    const legacy = f.flow('20.00');
    f.flows.push(legacy);
    await f.check('80.00', 1);
    legacy.auditorMemberId = f.tenant.memberId;
    await f.check('100.00', 2);
    const payment = f.pay();
    payment.companyServiceFee = money('0.01');
    payment.auditorMemberId = f.tenant.memberId;
    f.logs[0].deltaAmount = money('20.01');
    await f.check('120.00', 3);
  });
  it.each([
    ['坏 UUID', f => { f.logs[0].afterState.billId = `${prefix}坏号`; }],
    ['错方向', f => { f.logs[0].afterState.tradeDirection = 'RECEIVABLE'; }],
    ['毛额不等', f => { f.logs[0].deltaAmount = money('19.99'); }],
    ['重复凭据', f => f.logs.push(f.logs[0])],
    ['异单重证', f => f.logs.push(f.voucher(f.flows[0], f.unrelated))],
    ['错店', f => { Object.assign(f.bill, { storeId: f.otherStore }); }],
    ['已付归零', f => { f.bill.realAmount = money('0'); }],
    ['已删原单', f => { Object.assign(f.bill, { deletedAt: at }); }],
    ['已作废', f => { f.bill.billStatus = 'CANCELLED'; }],
    ['冲正性质', f => { f.flows[0].natureCode = 'REVERSAL'; }],
    ['仅冲正回链', f => { f.flows[0].reversedFromFlowId = randomUUID(); }],
  ] satisfies [string, (f: ReturnType<typeof fixture>) => void][])('%s：命中旧范围也不计', async (_, change) => {
    const f = fixture('STORE');
    f.pay();
    change(f);
    await f.check('0.00', 0);
  });
  it('异企业凭据不授予本店新行', async () => {
    const f = fixture();
    f.pay();
    f.logs[0].companyId = randomUUID();
    await f.check('0.00', 0);
  });
  it.each(['GROUP', 'STORE'] as const)('%s：同时间 201 笔包含尾笔，逐批核验', async range => {
    const f = fixture(range);
    for (let i = 0; i < 200; i++) f.pay();
    f.pay('80.00');
    await f.check('4080.00', 201);
    expect(f.tx.$queryRaw).toHaveBeenCalledTimes(range === 'GROUP' ? 2 : 0);
  });
});

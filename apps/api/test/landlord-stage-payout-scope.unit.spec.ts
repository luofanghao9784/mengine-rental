import { randomUUID } from 'node:crypto';
import { buildDefaultPositionCorePermissions } from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import { maskBankAccount } from '@mengine/domain-rules';
import { describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import { DEFAULT_VISIBLE_RANGE } from '../src/common/auth.guards';
import type { TenantContext } from '../src/common/tenant.context';
import type { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { FinanceService } from '../src/modules/finance/finance.service';
import { FinanceExcelService } from '../src/modules/finance/finance-excel.service';

const prefix = '测试-勿用-';
const remark = `${prefix}已付20.00元`;
const money = (n: number) => new Prisma.Decimal(n);
const amounts = { shouldAmount: '20.00', platformFee: '0.00', channelFee: '0.00', finalNetAmount: '20.00' };
const account = '0000000000000000';
// 按传入的查询逐层过滤，尤其区分「查备注原单」与「按当前范围查原单」。
function matches(row: unknown, where: unknown): boolean {
  if (!where || typeof where !== 'object') return row === where;
  if (!row || typeof row !== 'object') return false;
  return Object.entries(where).every(([key, value]) => {
    if (key === 'AND') return [value].flat().every(w => matches(row, w));
    if (key === 'OR') return value.some((w: unknown) => matches(row, w));
    const field = (row as Record<string, unknown>)[key];
    if (value === null || typeof value !== 'object') return field === value;
    if ('in' in value) return value.in.includes(field);
    if ('equals' in value) return field === value.equals;
    if ('not' in value) return field !== value.not;
    if ('contains' in value) return typeof field === 'string' && field.includes(value.contains);
    if ('gt' in value) return field instanceof Prisma.Decimal && field.gt(value.gt);
    if ('some' in value || 'none' in value) return Array.isArray(field) &&
      (!value.some || field.some(r => matches(r, value.some))) && (!value.none || !field.some(r => matches(r, value.none)));
    if ('is' in value) return matches(field, value.is);
    if ('isNot' in value) return !matches(field, value.isNot);
    return matches(field, value);
  });
}

function setup(range: TenantContext['dataRange'] = 'GROUP') {
  const companyId = randomUUID(), storeId = randomUUID(), otherStore = randomUUID(), cityId = randomUUID();
  const memberId: string = randomUUID(), groupId = randomUUID();
  const tenant: TenantContext = {
    companyId, storeId, cityId, memberId, groupId, userId: randomUUID(), sessionId: randomUUID(), requestId: randomUUID(),
    positionId: randomUUID(), displayName: `${prefix}经办`, phoneMasked: '', dataRange: range, isSuperManager: false,
    authCodes: ['finance:flow:view', 'finance:payout:manage'],
    fieldMaskingConfig: { viewHouseJoePrice: true, viewHouseDepositMoney: true },
    visibleRangePolicy: { ...DEFAULT_VISIBLE_RANGE, primaryScopeMode: range === 'STORE' ? 'SELF_RELATED' : 'ALL' },
    primaryVisibleStoreIds: [storeId, otherStore], workContextOptions: {
      canSelectCompany: false, canSelectCity: false, context: { workScopeMode: 'STORE', currentWorkStoreId: storeId, currentWorkCityId: cityId },
      stores: [storeId, otherStore].map(id => ({ id, cityId, storeName: `${prefix}门店`, cityName: `${prefix}城市` })),
    },
  };
  function payment(own: boolean) {
    const bill = { id: randomUUID(), companyId, storeId, billCode: `${prefix}${randomUUID()}`, billTerm: '第1期',
      counterpartyType: 'LANDLORD', tradeDirection: 'PAYABLE', sourceType: 'CONTRACT_CYCLE', billStatus: 'PARTIAL',
      deletedAt: null as Date | null, isInvalid: false, items: [] as object[],
      receivableAmount: money(100), realAmount: money(20), debtAmount: money(80),
      helperMemberId: own && range !== 'GROUP' ? memberId : null,
      housing: { groupId: own ? groupId : randomUUID(), storeId, deletedAt: null, businessType: 'WHOLE' } };
    const flow = { id: randomUUID(), companyId, storeId, serialNumber: `${prefix}${randomUUID()}`, transactionAt: new Date(),
      tradeAmount: money(20), companyServiceFee: money(0), tenantServiceFee: money(0), payeeServiceFee: money(0),
      tradeDirection: 'PAYABLE', natureCode: 'NORMAL', isReversed: false, reversedFromFlowId: null as string | null,
      allocations: [] as object[], _count: { allocations: 0 }, version: 1,
      auditorMemberId: null as string | null, reviewerMemberId: null, cashierMemberId: null, finalAuditorMemberId: null,
      auditStatus: 'PENDING', reviewStatus: 'PENDING', cashierStatus: 'PENDING', finalAuditStatus: 'PENDING',
      remark, remarkTenantName: null, remarkTemplate: null };
    const receipt = { companyId, entityType: 'FinanceFlowRecord', actionCode: 'LANDLORD_STAGE_SETTLED', entityId: flow.id,
      afterState: { billId: bill.id as string, tradeDirection: 'PAYABLE' }, deltaAmount: money(20), actorMemberId: own ? randomUUID() : memberId };
    return { bill, flow, receipt };
  }
  const a = payment(true), b = payment(true), other = payment(false);
  const payments = [a, b, other];
  const logs = payments.map(p => p.receipt);
  let sequence = 0;
  function order(p: typeof a) {
    const seq = String(++sequence).padStart(12, '0');
    return { id: `11111111-1111-4111-8111-${seq}`, orderNo: `${prefix}代付${seq}`, batchNo: `${prefix}批次`,
      companyId, storeId, createdAt: new Date('2032-01-01T00:00:00Z'), financeFlow: p.flow, financeFlowId: p.flow.id,
      ...amounts, payeeName: `${prefix}收款人`, bankAccountMasked: maskBankAccount(account),
      bankName: `${prefix}银行`, orderStatus: 'QUEUED', idempotencyKey: randomUUID() };
  }
  const orders = [order(a), order(other)];
  const scopedOrders = (where?: Prisma.EntrustPayoutOrderWhereInput) =>
    orders.filter(o => o.companyId === tenant.companyId && matches(o, where ?? {}));
  const rows = (where?: Prisma.FinanceFlowRecordWhereInput) =>
    payments.map(p => p.flow).filter(f => f.companyId === tenant.companyId && matches(f, where ?? {}));
  const tx = {
    $queryRaw: async (sql: Prisma.Sql) => rows().filter(f => sql.values.includes(f.companyId) && sql.values.includes(f.storeId))
      .map(f => ({ id: f.id, at: f.transactionAt.toISOString() })),
    positionRole: { findFirst: async () => ({ corePermissions: buildDefaultPositionCorePermissions(true) }) },
    businessRuleConfig: { findFirst: async () => null },
    financeBill: { findMany: vi.fn(async ({ where }: Prisma.FinanceBillFindManyArgs) => payments.map(p => p.bill).filter(r => matches(r, where))) },
    financialAuditLog: { findMany: vi.fn(async ({ where }: Prisma.FinancialAuditLogFindManyArgs) => logs.filter(r => matches(r, where))), create: vi.fn() },
    financeFlowRecord: {
      findFirst: async ({ where }: Prisma.FinanceFlowRecordFindFirstArgs) => rows(where)[0] ?? null,
      findMany: async ({ where }: Prisma.FinanceFlowRecordFindManyArgs) => rows(where),
      count: async ({ where }: Prisma.FinanceFlowRecordCountArgs) => rows(where).length,
    },
    entrustPayoutOrder: {
      count: async ({ where }: Prisma.EntrustPayoutOrderCountArgs) => scopedOrders(where).length,
      findFirst: async ({ where }: Prisma.EntrustPayoutOrderFindFirstArgs) => scopedOrders(where)[0] ?? null,
      findMany: vi.fn(async ({ where, take, orderBy, skip = 0, cursor }: Prisma.EntrustPayoutOrderFindManyArgs) => {
        const result = scopedOrders(where);
        if (orderBy) result.sort((l, r) => r.createdAt.getTime() - l.createdAt.getTime() ||
          (Array.isArray(orderBy) && orderBy.some(k => k.id === 'asc') ? l.id.localeCompare(r.id) : 0));
        const start = (cursor ? result.findIndex(o => o.id === cursor.id) : 0) + skip;
        return result.slice(start, take === undefined ? undefined : start + take);
      }),
      create: vi.fn(async ({ data }: { data: typeof orders[number] }) => {
        const p = payments.find(p => p.flow.id === data.financeFlowId)!;
        const newOrder = { ...order(p), ...data };
        orders.push(newOrder);
        return newOrder;
      }),
    },
  };
  const withTenant = vi.fn((_: string, read: (t: typeof tx) => unknown, _options?: object) => read(tx));
  const prisma = { withTenant } as unknown as TenantPrismaService;
  const service = new FinanceService(prisma), excel = new FinanceExcelService(prisma, service);
  const submit = (p = a, key: string = randomUUID(), store = storeId) => service.submitEntrustPayout(tenant, key, {
    financeFlowId: p.flow.id, storeId: store, walletId: randomUUID(), publicTag: 'PRIVATE_PERSON', ...amounts,
    payeeName: `${prefix}收款人`, bankAccountNo: account, bankName: `${prefix}银行`,
  });
  return { a, b, other, otherStore, orders, order, payments, logs, tenant, tx, service, excel, submit, withTenant };
}

describe('无库：无明细房东分期代付范围', () => {
  it('同组他人核销的未出纳原流按号可见，立即代付入队', async () => {
    const f = setup();
    expect((await f.service.listFlows(f.tenant, { keyword: f.a.flow.serialNumber, cashierStatus: 'PENDING' })).items)
      .toMatchObject([{ id: f.a.flow.id }]);
    expect(await f.submit()).toMatchObject({ ...amounts, financeFlowId: f.a.flow.id, orderStatus: 'QUEUED' });
    expect(f.tx.financialAuditLog.create).toHaveBeenCalledTimes(1);
  });
  it.each(['SELF', 'GROUP', 'STORE', '整店', 'COMPANY'] as const)('%s 列表按订单返回，旧授权保留', async range => {
    const f = setup(range === '整店' ? 'STORE' : range);
    if (range === '整店') f.tenant.visibleRangePolicy.primaryScopeMode = 'ALL';
    const broad = range === '整店' || range === 'COMPANY';
    const list = await f.service.listPayouts(f.tenant, {});
    expect(list.items.map(o => o.id)).toEqual((broad ? f.orders : [f.orders[0]]).map(o => o.id));
    expect(list.total).toBe(broad ? 2 : 1);
    expect(list.items[0]).toMatchObject({ ...amounts, bankAccountMasked: maskBankAccount(account), billAmount: '20.00',
      payableAmount: '20.00', actualAmount: '20.00', serviceFee: '0.00' });
    if (broad) expect(f.tx.financialAuditLog.findMany).not.toHaveBeenCalled();
    f.tenant.workContextOptions!.context.currentWorkStoreId = f.otherStore;
    expect(await f.service.listPayouts(f.tenant, {})).toEqual({ items: [], total: 0 });
  });
  it('导出的实际 XLSX 只有同事预建的可见单，四段为数值', async () => {
    const f = setup();
    const { buffer } = await f.excel.exportPayoutsExcel(f.tenant);
    expect(XLSX.utils.sheet_to_json(XLSX.read(buffer).Sheets['第1页'])).toMatchObject([{
      代付单号: f.orders[0].orderNo, 应代付金额: 20, 平台服务费: 0, 渠道手续费: 0, 最终实付净额: 20,
      收款账号: maskBankAccount(account),
    }]);
  });
  it.each(['SUCCESS', 'QUEUED', 'BANK_RETURNED_FAILED'])('%s：两种汇总不计他组', async status => {
    const f = setup();
    for (const o of f.orders) o.orderStatus = status;
    for (const successOnly of [true, false]) {
      const count = Number(!successOnly || status === 'SUCCESS'), value = count ? '20.00' : '0.00';
      expect(await f.service.getPayoutSummary(f.tenant, undefined, successOnly)).toEqual({
        totalCount: count, totalShouldAmount: value, totalPlatformFee: '0.00', totalChannelFee: '0.00',
        totalFinalNetAmount: value, totalBillAmount: value, totalPayableAmount: value, totalPayeeServiceFee: '0.00',
        totalServiceFee: '0.00', totalActualAmount: value,
      });
    }
  });
  it('重放按旧单自己的范围，不能借同店另一笔流取回订单', async () => {
    const f = setup();
    const [own, hidden] = f.orders;
    expect(await f.submit(f.a, own.idempotencyKey)).toMatchObject({ id: own.id, orderNo: own.orderNo });
    await expect(f.submit(f.b, own.idempotencyKey)).rejects.toMatchObject({ status: 400 });
    await expect(f.submit(f.a, hidden.idempotencyKey)).rejects.toMatchObject({ status: 403 });
    // 两店都在当前范围，只靠订单与已核证原流之间的店不符拒绝。
    f.tenant.workContextOptions!.context.workScopeMode = 'CITY';
    own.storeId = f.otherStore;
    await expect(f.submit(f.a, own.idempotencyKey)).rejects.toMatchObject({ status: 403 });
    expect(await f.service.listPayouts(f.tenant, {})).toEqual({ items: [], total: 0 });
    expect(f.tx.financialAuditLog.create).not.toHaveBeenCalled();
  });
  it('同一键串只在本企业重放，另一企业的原流和原单不授予访问', async () => {
    const f = setup();
    const [foreign] = f.orders;
    const beta = randomUUID(), store = randomUUID(), city = randomUUID(), group = randomUUID();
    f.tenant.companyId = beta;
    f.tenant.storeId = store;
    f.tenant.groupId = group;
    f.tenant.cityId = city;
    f.tenant.primaryVisibleStoreIds = [store];
    f.tenant.workContextOptions!.context = { workScopeMode: 'STORE', currentWorkStoreId: store, currentWorkCityId: city };
    f.tenant.workContextOptions!.stores = [{ id: store, cityId: city, storeName: `${prefix}乙店`, cityName: `${prefix}乙城` }];
    for (const row of [f.b.bill, f.b.receipt, f.b.flow]) row.companyId = beta;
    for (const row of [f.b.bill, f.b.flow, f.b.bill.housing]) row.storeId = store;
    f.b.bill.housing.groupId = group;
    expect(await f.service.listPayouts(f.tenant, {})).toEqual({ total: 0, items: [] });
    await expect(f.submit(f.a, foreign.idempotencyKey, store)).rejects.toMatchObject({ status: 403 });
    const own = await f.submit(f.b, foreign.idempotencyKey, store);
    expect(own.id).not.toBe(foreign.id);
    expect(own.financeFlowId).toBe(f.b.flow.id);
    expect(await f.submit(f.b, foreign.idempotencyKey, store)).toMatchObject({ id: own.id });
    expect(f.tx.financialAuditLog.create).toHaveBeenCalledTimes(1);
  });
  it('旧分摊授权无需账头凭据，同流另键另建订单', async () => {
    const f = setup();
    f.a.flow.allocations.push({ bill: f.a.bill });
    f.a.flow._count.allocations = 1;
    f.logs.length = 0;
    const own = await f.submit();
    expect(own.id).not.toBe(f.orders[0].id);
    expect((await f.service.listPayouts(f.tenant, {})).items.map(o => o.id)).toEqual([f.orders[0].id, own.id]);
    expect(await f.service.getPayoutSummary(f.tenant)).toMatchObject({ totalCount: 2, totalActualAmount: '40.00' });
  });
  it('两店可写仍校验所选流的店，只有可选无业务权限也不得写入', async () => {
    const f = setup();
    f.tenant.workContextOptions!.context.workScopeMode = 'CITY';
    await expect(f.submit(f.a, randomUUID(), f.otherStore)).rejects.toMatchObject({ status: 400 });
    f.tenant.primaryVisibleStoreIds = [f.otherStore];
    await expect(f.submit()).rejects.toMatchObject({ status: 403 });
    expect(f.tx.entrustPayoutOrder.create).not.toHaveBeenCalled();
  });
  it('同时间跨批跨页；同流不同单都计，双命中只计一次，只对本批余项去重查证', async () => {
    const f = setup();
    f.b.flow.auditorMemberId = f.tenant.memberId;
    const old = f.order(f.b);
    f.orders.push(old);
    for (let i = 0; i < 197; i++) f.orders.push(f.order(f.other));
    const last = f.order(f.a);
    const excluded = f.order(f.b);
    excluded.batchNo += '外';
    excluded.orderStatus = 'SUCCESS';
    f.orders.push(last, excluded);
    f.orders.reverse();
    const result = await f.service.listPayouts(f.tenant, { orderStatus: 'QUEUED', batchNo: last.batchNo }, 2, 2);
    expect([result.total, result.items.map(r => r.id)]).toEqual([3, [last.id]]);
    expect(f.tx.financialAuditLog.findMany.mock.calls.map(([q]) => q.where?.entityId)).toEqual([
      { in: [f.a.flow.id, f.other.flow.id] }, { in: [f.a.flow.id] },
    ]);
    expect(f.withTenant.mock.calls[0][2]).toMatchObject({ isolationLevel: 'RepeatableRead' });
    f.tx.financialAuditLog.findMany.mockClear();
    expect(await f.service.getPayoutSummary(f.tenant, undefined, true)).toMatchObject({ totalCount: 1, totalActualAmount: '20.00' });
    expect(f.tx.financialAuditLog.findMany).not.toHaveBeenCalled();
    expect(await f.service.getPayoutSummary(f.tenant)).toMatchObject({ totalCount: 4, totalActualAmount: '80.00' });
    for (const filters of [{ batchNo: excluded.batchNo }, { orderStatus: excluded.orderStatus }]) {
      const { items, total } = await f.service.listPayouts(f.tenant, filters);
      expect([total, items.map(o => o.id)]).toEqual([1, [excluded.id]]);
    }
  });
  it.each([
    ['无证', f => f.logs.shift()], ['坏单号', f => { f.a.receipt.afterState.billId = '测试-勿用-坏号'; }],
    ['错方向', f => { f.a.receipt.afterState.tradeDirection = 'RECEIVABLE'; }],
    ['非正', f => { f.a.receipt.deltaAmount = money(0); }], ['毛额不等', f => { f.a.flow.companyServiceFee = money(1); }],
    ['重证', f => f.logs.push(f.a.receipt)], ['另指他单', f => f.logs.push({ ...f.other.receipt, entityId: f.a.flow.id })],
    ['原单错店', f => { f.a.bill.storeId = f.otherStore; }], ['已冲', f => { f.a.flow.isReversed = true; }],
    ['冲正流', f => { f.a.flow.natureCode = 'REVERSAL'; f.a.flow.reversedFromFlowId = f.b.flow.id; }],
    ['原单失效', f => { f.a.bill.isInvalid = true; }], ['已删', f => { f.a.bill.deletedAt = new Date(); }],
    ['有费用行', f => f.a.bill.items.push({})], ['已付归零', f => { f.a.bill.realAmount = money(0); }],
  ] satisfies [string, (f: ReturnType<typeof setup>) => void][])('%s 不新增行权', async (_, change) => {
    const f = setup();
    change(f);
    await expect(f.submit()).rejects.toMatchObject({ status: 403 });
    expect(await f.service.listPayouts(f.tenant, {})).toEqual({ total: 0, items: [] });
    expect(await f.service.getPayoutSummary(f.tenant)).toMatchObject({ totalCount: 0, totalActualAmount: '0.00' });
    expect(f.tx.financialAuditLog.create).not.toHaveBeenCalled();
  });
});

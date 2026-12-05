import { randomUUID } from 'node:crypto';
import { buildDefaultPositionCorePermissions } from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import { maskBankAccount, REDACTED_MONEY as hidden } from '@mengine/domain-rules';
import { describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import { DEFAULT_VISIBLE_RANGE } from '../src/common/auth.guards';
import type { TenantContext } from '../src/common/tenant.context';
import type { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { FinanceService } from '../src/modules/finance/finance.service';
import { FinanceExcelService } from '../src/modules/finance/finance-excel.service';
import { OperationsService } from '../src/modules/operations/operations.service';

const prefix = '测试-勿用-';
const remark = `${prefix}已付20.00元`;
const money = (n: number) => new Prisma.Decimal(n);
const amounts = { shouldAmount: '20.00', platformFee: '0.00', channelFee: '0.00', finalNetAmount: '20.00' };
const hiddenFour = { shouldAmount: hidden, platformFee: hidden, channelFee: hidden, finalNetAmount: hidden };
const hiddenRow = { ...hiddenFour, payableAmount: hidden, actualAmount: hidden, serviceFee: hidden, billAmount: hidden, payeeServiceFee: hidden };
const allTotals = (totalCount: number, value: string) => ({
  totalCount, totalShouldAmount: value, totalPlatformFee: value, totalChannelFee: value, totalFinalNetAmount: value,
  totalBillAmount: value, totalPayableAmount: value, totalPayeeServiceFee: value, totalServiceFee: value, totalActualAmount: value,
});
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
    if ('gte' in value || 'lte' in value || 'lt' in value) return field instanceof Date &&
      (!value.gte || field >= value.gte) && (!value.lte || field <= value.lte) && (!value.lt || field < value.lt);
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
    authCodes: ['finance:bill:view', 'finance:flow:view', 'finance:payout:manage'],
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
       bankName: `${prefix}银行`, orderStatus: 'QUEUED', actualPaidAt: null as Date | null, idempotencyKey: randomUUID() };
  }
  const orders = [order(a), order(other)];
  const scopedOrders = (where?: Prisma.EntrustPayoutOrderWhereInput) =>
    orders.filter(o => o.companyId === tenant.companyId && matches(o, where ?? {}));
  const rows = (where?: Prisma.FinanceFlowRecordWhereInput) =>
    payments.map(p => p.flow).filter(f => f.companyId === tenant.companyId && matches(f, where ?? {}));
  const corePermissions = buildDefaultPositionCorePermissions(true);
  const tx = {
    $queryRaw: async (sql: Prisma.Sql) => rows().filter(f => sql.values.includes(f.companyId) && sql.values.includes(f.storeId))
      .map(f => ({ id: f.id, at: f.transactionAt.toISOString() })),
    positionRole: { findFirst: async () => ({ corePermissions }) },
    businessRuleConfig: { findFirst: async () => null },
    financeBill: { findMany: vi.fn(async ({ where }: Prisma.FinanceBillFindManyArgs) => payments.map(p => p.bill).filter(r => matches(r, where))) },
    financialAuditLog: { findMany: vi.fn(async ({ where }: Prisma.FinancialAuditLogFindManyArgs) => logs.filter(r => matches(r, where))), create: vi.fn() },
    financeFlowRecord: {
      findFirst: async ({ where }: Prisma.FinanceFlowRecordFindFirstArgs) => rows(where)[0] ?? null,
      findMany: async ({ where }: Prisma.FinanceFlowRecordFindManyArgs) => rows(where),
      count: vi.fn(async ({ where }: Prisma.FinanceFlowRecordCountArgs) => rows(where).length),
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
  return { a, b, other, otherStore, orders, order, payments, logs, tenant, tx, service, excel, submit, withTenant, corePermissions };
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
    f.tenant.fieldMaskingConfig.viewHouseJoePrice = false;
    const masked = await f.service.listPayouts(f.tenant, {});
    expect(masked.items.map(o => o.id)).toEqual(list.items.map(o => o.id));
    for (const row of masked.items) expect(row).toMatchObject(hiddenRow);
    f.tenant.workContextOptions!.context.currentWorkStoreId = f.otherStore;
    expect(await f.service.listPayouts(f.tenant, {})).toEqual({ items: [], total: 0 });
  });
  it('有效核心权缺失：首次和同键重放按本次读取人返回；写库和审计仍为真值', async () => {
    const f = setup(), key = randomUUID();
    f.corePermissions.WHOLE.landlordFields.purchasePrice = false;
    const created = await f.submit(f.a, key);
    expect(created).toMatchObject({ ...hiddenFour, orderStatus: 'QUEUED' });
    expect(f.orders.find(o => o.id === created.id)).toMatchObject(amounts);
    expect(f.tx.financialAuditLog.create.mock.calls[0][0].data).toMatchObject({ deltaAmount: '20.00', afterState: amounts });
    f.corePermissions.WHOLE.landlordFields.purchasePrice = true;
    expect(await f.submit(f.a, key)).toMatchObject({ ...amounts, id: created.id });
    f.tenant.fieldMaskingConfig.viewHouseJoePrice = false;
    expect(await f.submit(f.a, key)).toMatchObject({ ...hiddenFour, id: created.id });
    expect(f.tx.financialAuditLog.create).toHaveBeenCalledTimes(1);
  });
  it('导出的实际 XLSX 只有同事预建的可见单，四段为数值', async () => {
    const f = setup();
    const { buffer } = await f.excel.exportPayoutsExcel(f.tenant);
    expect(XLSX.utils.sheet_to_json(XLSX.read(buffer).Sheets['第1页'])).toMatchObject([{
      代付单号: f.orders[0].orderNo, 应代付金额: 20, 平台服务费: 0, 渠道手续费: 0, 最终实付净额: 20,
      收款账号: maskBankAccount(account),
    }]);
    f.tenant.fieldMaskingConfig.viewHouseJoePrice = false;
    const masked = await f.excel.exportPayoutsExcel(f.tenant);
    expect(XLSX.utils.sheet_to_json(XLSX.read(masked.buffer).Sheets['第1页'])).toMatchObject([{
      代付单号: f.orders[0].orderNo, 应代付金额: hidden, 平台服务费: hidden, 渠道手续费: hidden, 最终实付净额: hidden,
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
      const limited = { ...f.tenant, fieldMaskingConfig: {} };
      expect(await f.service.getPayoutSummary(limited, undefined, successOnly)).toEqual(allTotals(count, count ? hidden : '0.00'));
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

const paymentAmounts = { shouldAmount: '30.00', platformFee: '1.20', channelFee: '0.80', finalNetAmount: '28.00' };
const paymentTotal = { totalCount: 1, totalShouldAmount: '30.00', totalPlatformFee: '1.20', totalChannelFee: '0.80',
  totalFinalNetAmount: '28.00', totalPayableAmount: '28.00', totalActualAmount: '30.00', totalServiceFee: '2.00',
  totalBillAmount: '28.35', totalPayeeServiceFee: '0.35' };

function reportFixture(at = '2026-12-04T17:00:00Z') {
  const f = setup();
  f.tenant.fieldMaskingConfig = { ...f.tenant.fieldMaskingConfig, viewLeasePrice: true, viewTenantsDepositMoney: true };
  for (const [p, direction, amount] of [[f.a, 'PAYABLE', 30], [f.b, 'RECEIVABLE', 40]] as const) {
    Object.assign(p.bill, { tradeDirection: direction, tradeDate: new Date('2026-12-05T00:00:00Z'),
      receivableAmount: money(amount), realAmount: money(amount), debtAmount: money(0), billStatus: 'SETTLED' });
    Object.assign(p.flow, { tradeDirection: direction, tradeAmount: money(amount), transactionAt: new Date(at) });
    p.flow.allocations.push({ bill: p.bill });
    p.flow._count.allocations = 1;
  }
  Object.assign(f.orders[0], paymentAmounts, { createdAt: new Date(at), orderStatus: 'SUCCESS',
    actualPaidAt: new Date('2026-12-05T17:12:34Z') });
  const empty = { findMany: () => [] };
  const contractTreaty = { findMany: vi.fn((_args: Prisma.ContractTreatyFindManyArgs) => []) };
  const tx = { ...f.tx, storeFront: empty, room: empty, contractTreaty, companyMember: empty };
  const reports = new OperationsService({ withTenant: (_: string, read: (t: typeof tx) => unknown) => read(tx) } as unknown as TenantPrismaService);
  const report = async (startDate?: string, endDate?: string) =>
    (await reports.getReportsSummary(f.tenant, { startDate, endDate, storeId: f.tenant.storeId })).financeSummary;
  return { ...f, report, contractTreaty };
}

describe('财务报表与代付列表的上海业务日', () => {
  it('同一组凌晨 01:00 的收付及成功单分别查 4、5 日', async () => {
    const f = reportFixture();
    const prev = await f.report('2026-12-04', '2026-12-04');
    const day = await f.report('2026-12-05', '2026-12-05');
    expect([prev, day]).toEqual([
      { receivableTotal: '0.00', receivableSettled: '0.00', receivableDebt: '0.00', payableTotal: '0.00',
        payableSettled: '0.00', payableDebt: '0.00', validFlowCount: 0, payoutSuccessNetTotal: '0.00', payoutFeeTotal: '0.00' },
      { receivableTotal: '40.00', receivableSettled: '40.00', receivableDebt: '0.00', payableTotal: '30.00',
        payableSettled: '30.00', payableDebt: '0.00', validFlowCount: 2, payoutSuccessNetTotal: '28.00', payoutFeeTotal: '2.00' },
    ]);
  });

  it.each([
    ['2026-12-04T15:59:59Z', '2026-12-04 23:59', false], ['2026-12-04T16:00:00Z', '2026-12-05 00:00', true],
    ['2026-12-04T23:59:59Z', '2026-12-05 07:59', true], ['2026-12-05T00:00:00Z', '2026-12-05 08:00', true],
    ['2026-12-05T15:59:59.999Z', '2026-12-05 23:59', true], ['2026-12-05T16:00:00Z', '2026-12-06 00:00', false],
  ] as const)('%s：同一时刻的流水和成功单仅按上海创建日贡献', async (at, minute, included) => {
    const f = reportFixture(at);
    expect(await f.report('2026-12-05', '2026-12-05')).toMatchObject({
      validFlowCount: included ? 2 : 0, payoutSuccessNetTotal: included ? '28.00' : '0.00',
      payoutFeeTotal: included ? '2.00' : '0.00', receivableSettled: '40.00', payableSettled: '30.00',
    });
    expect((await f.service.listPayouts(f.tenant, {})).items).toMatchObject([{ id: f.orders[0].id, createdAt: minute }]);
  });

  it.each([
    [undefined, undefined, undefined, undefined, true], ['', '', undefined, undefined, true],
    ['2026-12-05', '', '2026-12-04T16:00Z', undefined, true],
    ['2026-12-06', '', '2026-12-05T16:00Z', undefined, false],
    ['', '2026-12-04', undefined, '2026-12-04T16:00Z', false],
    ['', '2026-12-05', undefined, '2026-12-05T16:00Z', true],
    ['2026-12-04', '2026-12-06', '2026-12-03T16:00Z', '2026-12-06T16:00Z', true],
    ['2026-12-05', '2026-12-04', '2026-12-04T16:00Z', '2026-12-04T16:00Z', false],
    ['2026-02-30', '2026-02-30', '2026-03-01T16:00Z', '2026-03-02T16:00Z', false],
  ] as const)('%s 至 %s：核实际查询界值与命中', async (start, end, lower, upper, included) => {
    const f = reportFixture();
    const summary = await f.report(start, end);
    const bounds = { ...(lower && { gte: new Date(lower) }), ...(upper && { lt: new Date(upper) }) };
    for (const [clauses, field] of [
      [f.tx.financeFlowRecord.count.mock.calls[0][0].where?.AND, 'transactionAt'],
      [f.tx.entrustPayoutOrder.findMany.mock.calls[0][0].where?.AND, 'createdAt'],
    ] as const) {
      expect([clauses].flat().filter(clause => clause && field in clause)).toEqual(lower || upper ? [{ [field]: bounds }] : []);
    }
    expect(summary).toMatchObject({ validFlowCount: included ? 2 : 0, payoutSuccessNetTotal: included ? '28.00' : '0.00',
      payoutFeeTotal: included ? '2.00' : '0.00' });
  });

  it('账单日和合同交集保留原 DATE 比较', async () => {
    const f = reportFixture();
    await f.report('2026-12-04', '2026-12-05');
    const gte = new Date('2026-12-04T00:00:00.000Z'), lte = new Date('2026-12-05T23:59:59.999Z');
    expect(f.tx.financeBill.findMany.mock.calls[0][0].where?.AND).toContainEqual({ tradeDate: { gte, lte } });
    const contracts = f.contractTreaty.findMany.mock.calls[0][0].where?.AND;
    expect(contracts).toContainEqual({ contractEnd: { gte } });
    expect(contracts).toContainEqual({ contractStart: { lte } });
  });

  it('代付创建和次日到账分别显示上海分钟；未到账保留 null', async () => {
    const f = reportFixture();
    const order = f.orders[0];
    const row = async () => (await f.service.listPayouts(f.tenant, {})).items.find(r => r.id === order.id);
    expect(await row()).toMatchObject({ orderNo: order.orderNo, createdAt: '2026-12-05 01:00', actualPaidAt: '2026-12-06 01:12' });
    order.actualPaidAt = null;
    expect((await row())?.actualPaidAt).toBeNull();
  });
});

describe('既有代付订单按金额来源判权', () => {
  it.each(['0.35', '0.00'])('同单仅撤流水查看码，原流手续费 %s 及依赖项遮蔽', async fee => {
    const f = setup();
    f.a.flow.auditorMemberId = f.tenant.memberId;
    f.a.flow.payeeServiceFee = new Prisma.Decimal(fee);
    Object.assign(f.orders[0], paymentAmounts, { orderStatus: 'SUCCESS' });
    for (const flowView of [true, false]) {
      if (!flowView) f.tenant.authCodes = f.tenant.authCodes.filter(code => code !== 'finance:flow:view');
      const bill = fee === '0.35' ? '28.35' : '28.00';
      const { items, total } = await f.service.listPayouts(f.tenant, {});
      expect(total).toBe(1);
      expect(items).toMatchObject([{ ...paymentAmounts, id: f.orders[0].id, payableAmount: '28.00', serviceFee: '2.00',
        actualAmount: '30.00', payeeServiceFee: flowView ? fee : hidden, billAmount: flowView ? bill : hidden }]);
      for (const only of [true, false]) expect(await f.service.getPayoutSummary(f.tenant, undefined, only)).toEqual({
        ...paymentTotal, totalBillAmount: flowView ? bill : hidden, totalPayeeServiceFee: flowView ? fee : hidden,
      });
    }
  });

  it('迁店或冲正后仅靠分期凭据不授行，独立审级关系保留原店历史单及其金额权限', async () => {
    const f = setup(), order = f.orders[0];
    order.orderStatus = 'SUCCESS';
    f.a.bill.storeId = f.otherStore;
    f.a.bill.housing.storeId = f.otherStore;
    expect(await f.service.listPayouts(f.tenant, {})).toEqual({ total: 0, items: [] });
    f.a.flow.auditorMemberId = f.tenant.memberId;
    f.a.flow.isReversed = true;
    f.tenant.fieldMaskingConfig = {};
    expect((await f.service.listPayouts(f.tenant, {})).items).toMatchObject([{ id: order.id, ...hiddenRow }]);
    expect(await f.submit(f.a, order.idempotencyKey)).toMatchObject({ id: order.id, ...hiddenFour });
    expect(await f.service.getPayoutSummary(f.tenant, undefined, true)).toEqual(allTotals(1, hidden));
    f.tenant.workContextOptions!.context.currentWorkStoreId = f.otherStore;
    expect(await f.service.listPayouts(f.tenant, {})).toEqual({ total: 0, items: [] });
    expect(await f.service.getPayoutSummary(f.tenant)).toEqual(allTotals(0, '0.00'));
  });

  it('超管不受岗位操作码及字段开关限制', async () => {
    const f = setup();
    f.tenant.isSuperManager = true;
    f.tenant.authCodes = [];
    f.tenant.fieldMaskingConfig = {};
    const { items, total } = await f.service.listPayouts(f.tenant, {});
    expect(total).toBe(2);
    for (const row of items) expect(row).toMatchObject({ ...amounts, payableAmount: '20.00', actualAmount: '20.00',
      serviceFee: '0.00', payeeServiceFee: '0.00', billAmount: '20.00' });
  });

  it.each(['同批', '跨批收入在后', '跨批收入在前'])('%s：原流方向不同，九项合计逐项保留隐藏贡献', async mode => {
    const f = setup();
    for (const p of [f.a, f.b]) p.flow.auditorMemberId = f.tenant.memberId;
    f.a.flow.payeeServiceFee = money(0.35);
    f.b.flow.tradeDirection = 'RECEIVABLE';
    const first = f.orders[0];
    if (mode !== '同批') for (let i = 0; i < 198; i++) f.orders.push(f.order(f.other));
    const last = f.order(f.b);
    f.orders.push(last);
    if (mode === '跨批收入在前') [first.id, last.id] = [last.id, first.id];
    for (const o of f.orders) o.orderStatus = 'SUCCESS';
    Object.assign(first, paymentAmounts);
    const incomeAmounts = { shouldAmount: '40.00', platformFee: '2.40', channelFee: '0.60', finalNetAmount: '37.00' };
    Object.assign(last, incomeAmounts);
    const { items, total } = await f.service.listPayouts(f.tenant, {});
    expect(total).toBe(2);
    expect(items.find(o => o.id === first.id)).toMatchObject({ ...paymentAmounts, payableAmount: '28.00', actualAmount: '30.00',
      serviceFee: '2.00', billAmount: '28.35', payeeServiceFee: '0.35' });
    expect(items.find(o => o.id === last.id)).toMatchObject({ ...incomeAmounts, payableAmount: '37.00', actualAmount: '40.00',
      serviceFee: '3.00', billAmount: hidden, payeeServiceFee: hidden });
    expect(f.tx.entrustPayoutOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
      include: expect.objectContaining({ financeFlow: { select: expect.objectContaining({ tradeDirection: true }) } }),
    }));
    const both = { totalCount: 2, totalShouldAmount: '70.00', totalPlatformFee: '3.60', totalChannelFee: '1.40',
      totalFinalNetAmount: '65.00', totalPayableAmount: '65.00', totalActualAmount: '70.00', totalServiceFee: '5.00',
      totalBillAmount: hidden, totalPayeeServiceFee: hidden };
    for (const status of ['SUCCESS', 'QUEUED']) {
      last.orderStatus = status;
      expect(await f.service.getPayoutSummary(f.tenant)).toEqual(both);
      expect(await f.service.getPayoutSummary(f.tenant, undefined, true)).toEqual(status === 'SUCCESS' ? both : paymentTotal);
    }
    expect(f.tx.entrustPayoutOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
      select: expect.objectContaining({ financeFlow: { select: expect.objectContaining({ tradeDirection: true }) } }),
    }));
  });

  it('财务报表：隐藏零值也遮蔽所在方向，业务类型、本人、押金和范围沿用账单规则', async () => {
    const f = setup();
    const tradeDate = new Date('2032-01-01T00:00:00Z');
    const payableBill = { ...f.a.bill, tradeDate };
    const receivableBill = {
      ...f.b.bill, tradeDate, tradeDirection: 'RECEIVABLE', sourceType: 'MANUAL_ENTRY',
      salesmanMemberId: f.tenant.memberId,
      housing: { ...f.b.bill.housing, businessType: 'JOINT' },
      items: [{ level2Code: 'deposit' }],
      receivableAmount: money(0), realAmount: money(0), debtAmount: money(0),
    };
    const outsideGroup = { ...f.other.bill, tradeDate };
    const empty = { findMany: () => [] };
    const tx = {
      ...f.tx, storeFront: empty, room: empty, contractTreaty: empty, companyMember: empty,
      financeBill: {
        findMany: async ({ where }: Prisma.FinanceBillFindManyArgs) =>
          [payableBill, receivableBill, outsideGroup].filter(bill => matches(bill, where)),
      },
    };
    const reports = new OperationsService({ withTenant: (_: string, read: (t: typeof tx) => unknown) => read(tx) } as unknown as TenantPrismaService);
    const tenant = { ...f.tenant, fieldMaskingConfig: {
      viewLeasePrice: true, viewHouseJoePrice: true, viewTenantsDepositMoney: true,
    } };
    const report = async (day = '2032-01-01') =>
      (await reports.getReportsSummary(tenant, { storeId: tenant.storeId, startDate: day, endDate: day })).financeSummary;
    const recZero = { receivableTotal: '0.00', receivableSettled: '0.00', receivableDebt: '0.00' };
    const recHidden = { receivableTotal: hidden, receivableSettled: hidden, receivableDebt: hidden };
    const payHidden = { payableTotal: hidden, payableSettled: hidden, payableDebt: hidden };
    const payVisible = { payableTotal: '100.00', payableSettled: '20.00', payableDebt: '80.00' };
    f.corePermissions.JOINT.tenantFields.leasePrice = false;
    f.corePermissions.JOINT.salesmanSelfBypass = true;
    expect(await report()).toMatchObject({ ...recZero, ...payHidden });
    receivableBill.salesmanMemberId = randomUUID();
    expect(await report()).toMatchObject({ ...recHidden, ...payHidden });
    receivableBill.salesmanMemberId = f.tenant.memberId;
    tenant.fieldMaskingConfig.viewTenantsDepositMoney = false;
    payableBill.billTerm = '第2期';
    expect(await report()).toMatchObject({ ...recHidden, ...payVisible });
    expect(await report('2032-01-02')).toMatchObject({ ...recZero,
      payableTotal: '0.00', payableSettled: '0.00', payableDebt: '0.00',
    });
  });

  it('财务报表：同一成功单的净额与两费按权贡献；期外、店外、范围外、非成功不计', async () => {
    const f = setup();
    f.a.flow.allocations.push({ bill: f.a.bill });
    const [order, outsideGroup] = f.orders;
    const date = new Date('2032-02-01T00:00:00Z');
    Object.assign(order, { orderStatus: 'SUCCESS', finalNetAmount: '5158.40', platformFee: '26.00', channelFee: '15.60' });
    outsideGroup.orderStatus = 'SUCCESS';
    f.orders.push({ ...f.order(f.a), orderStatus: 'SUCCESS', createdAt: date },
      { ...f.order(f.a), orderStatus: 'SUCCESS', storeId: f.otherStore }, f.order(f.a));
    const empty = { findMany: () => [] };
    const tx = { ...f.tx, storeFront: empty, room: empty, contractTreaty: empty, companyMember: empty };
    const reports = new OperationsService({ withTenant: (_: string, read: (t: typeof tx) => unknown) => read(tx) } as unknown as TenantPrismaService);
    const report = async (tenant: TenantContext, day = '2032-01-01') =>
      (await reports.getReportsSummary(tenant, { storeId: tenant.storeId, startDate: day, endDate: day })).financeSummary;
    const full = await report(f.tenant);
    expect(full).toMatchObject({ payoutSuccessNetTotal: '5158.40', payoutFeeTotal: '41.60' });
    for (const limited of [{ ...f.tenant, fieldMaskingConfig: {} },
      { ...f.tenant, authCodes: ['finance:flow:view', 'finance:bill:view'] }]) {
      expect(await report(limited)).toEqual({ ...full, payoutSuccessNetTotal: hidden, payoutFeeTotal: hidden });
      expect(await report(limited, '2032-01-02')).toMatchObject({ payoutSuccessNetTotal: '0.00', payoutFeeTotal: '0.00' });
    }
    Object.assign(order, { platformFee: '0.00', channelFee: '0.00' });
    expect(await report({ ...f.tenant, fieldMaskingConfig: {} })).toMatchObject({ payoutSuccessNetTotal: hidden, payoutFeeTotal: hidden });
  });
});

import { randomUUID } from 'node:crypto';
import { buildDefaultPositionCorePermissions } from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import { maskPersonName, REDACTED_MONEY } from '@mengine/domain-rules';
import { describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import { DEFAULT_VISIBLE_RANGE } from '../src/common/auth.guards';
import type { TenantContext } from '../src/common/tenant.context';
import type { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { FinanceExcelService } from '../src/modules/finance/finance-excel.service';
import { FinanceService } from '../src/modules/finance/finance.service';

const prefix = '测试-勿用-';
const remark = `${prefix}已付20.00元`;
const masked = `${prefix}已付${REDACTED_MONEY}元`;
const money = (value: string) => new Prisma.Decimal(value);
const date = new Date('2032-01-01T12:00:00Z');

// 无库夹具按服务实际提交的 where 过滤；不预先把某个 ID 标成“可见”。
function matches(row: unknown, where: unknown): boolean {
  if (!where || typeof where !== 'object') return row === where;
  if (!row || typeof row !== 'object') return false;
  const fields = row as Record<string, unknown>;
  return Object.entries(where).every(([key, value]) => {
    if (key === 'AND') return [value].flat().every(w => matches(row, w));
    if (key === 'OR') return value.some((w: unknown) => matches(row, w));
    if (key === 'NOT') return ![value].flat().some(w => matches(row, w));
    const field = fields[key];
    if (field instanceof Date) {
      if (value === null) return false;
      if (typeof value === 'string') return field.getTime() === Date.parse(value);
      if (value.lt && field >= new Date(value.lt)) return false;
      if (value.gte && field < new Date(value.gte)) return false;
      if (value.lte && field > new Date(value.lte)) return false;
      return true;
    }
    if (value === null || typeof value !== 'object') return field === value;
    if ('some' in value || 'none' in value) {
      const rows = field as unknown[];
      return (!value.some || rows.some(r => matches(r, value.some))) &&
        (!value.none || !rows.some(r => matches(r, value.none)));
    }
    if ('path' in value) return (field as Record<string, unknown>)[value.path[0]] === value.equals;
    if ('in' in value) return value.in.includes(field);
    if ('not' in value && field === value.not) return false;
    if ('equals' in value) return field === value.equals;
    if ('not' in value) return true;
    if ('contains' in value) return typeof field === 'string' && field.toLowerCase().includes(value.contains.toLowerCase());
    if ('gt' in value) return field instanceof Prisma.Decimal ? field.gt(value.gt) : typeof field === 'string' && field > value.gt;
    if ('isNot' in value) return !matches(field, value.isNot);
    if ('is' in value) return matches(field, value.is);
    return matches(field, value);
  });
}

function setup(range: 'SELF' | 'GROUP' | 'STORE' = 'SELF') {
  const companyId = randomUUID(), memberId = randomUUID(), groupId = randomUUID();
  const storeId = randomUUID(), otherStore = randomUUID(), cityId = randomUUID();
  const tenant: TenantContext = {
    userId: randomUUID(), sessionId: randomUUID(), cityId, displayName: `${prefix}员工`, phoneMasked: '', requestId: randomUUID(),
    authCodes: ['finance:bill:view', 'finance:flow:view', 'finance:flow:reverse'],
    companyId, storeId, memberId, groupId, positionId: randomUUID(), dataRange: range, isSuperManager: false,
    primaryVisibleStoreIds: [storeId, otherStore], fieldMaskingConfig: { viewHouseJoePrice: true, viewHouseDepositMoney: false },
    visibleRangePolicy: { ...DEFAULT_VISIBLE_RANGE, primaryScopeMode: range === 'STORE' ? 'SELF_RELATED' : 'ALL' },
    workContextOptions: { canSelectCompany: false, canSelectCity: false,
      context: { workScopeMode: 'STORE', currentWorkStoreId: storeId, currentWorkCityId: cityId },
      stores: [storeId, otherStore].map(id => ({ id, cityId, cityName: `${prefix}城市`, storeName: `${prefix}店` })) },
  };
  const bill = {
    companyId, storeId, id: randomUUID(), billCode: `${prefix}首期`, billTerm: '第1期', billStatus: 'PARTIAL',
    deletedAt: null as Date | null, isInvalid: false, items: [] as object[], contractId: randomUUID(),
    contract: { rentType: 'LANDLORD_PAYABLE' }, counterpartyType: 'LANDLORD', tradeDirection: 'PAYABLE', sourceType: 'CONTRACT_CYCLE',
    salesmanMemberId: range === 'GROUP' ? randomUUID() : memberId, housing: { groupId, storeId, businessType: 'WHOLE', deletedAt: null },
    realAmount: money('20.00'), receivableAmount: money('100.00'), debtAmount: money('80.00'), version: 2,
    tradeDate: date, serviceFeeAmount: money('0'), lateFeeAmount: money('0'), flowAllocations: [], collectionRecords: [],
  };
  const unrelated = { ...bill, id: randomUUID(), salesmanMemberId: randomUUID(), housing: { ...bill.housing, groupId: randomUUID() } };
  let seq = 0;
  function payment() {
    const id = `11111111-1111-4111-8111-${String(++seq).padStart(12, '0')}`;
    return { id, serialNumber: `${prefix}原流${seq}`, storeId, companyId, transactionAt: date, createdAt: date,
      tradeAmount: money('20.00'), companyServiceFee: money('0'), tenantServiceFee: money('0'), payeeServiceFee: money('0'),
      paymentMethodCode: 'cash', tradeDirection: 'PAYABLE', natureCode: 'NORMAL', isReversed: false, reversedFromFlowId: null as string | null,
      version: 1, allocations: [] as object[], _count: { allocations: 0 }, store: { storeName: `${prefix}店` },
      auditorMemberId: null as string | null, reviewerMemberId: null, cashierMemberId: null, finalAuditorMemberId: null,
      cashierStatus: 'PENDING', remark, remarkTenantName: null as string | null, remarkTemplate: null as string | null,
      lateAmount: money('0'), entrustPayoutOrders: [] };
  }
  const first = payment(), other = payment();
  const flows = [first, other];
  const voucher = (f: typeof first, b: typeof bill) => ({
    companyId, actionCode: 'LANDLORD_STAGE_SETTLED', entityType: 'FinanceFlowRecord', entityId: f.id,
    actorMemberId: b === unrelated ? memberId : unrelated.salesmanMemberId, deltaAmount: f.tradeAmount,
    afterState: { billId: b.id as string, tradeDirection: 'PAYABLE' },
  });
  const logs = [voucher(first, bill), voucher(other, unrelated)];
  const bills = [bill, unrelated];
  const tx = {
    $queryRaw: vi.fn(async (sql: Prisma.Sql) => {
      expect(sql.text).toContain('FROM financial_audit_logs');
      expect(sql.text).toContain('ORDER BY f.transaction_at DESC, f.id ASC LIMIT');
      expect(sql.values.at(-1)).toBe(200);
      const rows = flows.filter(f => sql.values.includes(f.companyId) && sql.values.includes(f.storeId) &&
        !f.isReversed && !f.reversedFromFlowId && !f.allocations.length && logs.some(l => l.entityId === f.id))
        .sort((a, b) => b.transactionAt.getTime() - a.transactionAt.getTime() || a.id.localeCompare(b.id));
      const start = rows.findIndex(f => f.id === sql.values.at(-2)) + 1;
      return rows.slice(start, start + 200).map(f => ({ id: f.id, at: f.transactionAt.toISOString() }));
    }),
    $executeRaw: vi.fn(), contractRentStage: { findFirst: async () => ({ payCount: 1 }) },
    businessRuleConfig: { findFirst: async () => null },
    positionRole: { findFirst: async () => ({ corePermissions: buildDefaultPositionCorePermissions(true) }) },
    financeBill: {
      findMany: vi.fn(async ({ where }: Prisma.FinanceBillFindManyArgs) => bills.filter(b => matches(b, where))),
      findFirst: async ({ where }: Prisma.FinanceBillFindFirstArgs) => bills.find(b => matches(b, where)),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    financialAuditLog: {
      findMany: vi.fn(async ({ where }: Prisma.FinancialAuditLogFindManyArgs) => logs.filter(l => matches(l, where))),
      create: vi.fn(),
    },
    financeFlowRecord: {
      findFirst: async ({ where }: Prisma.FinanceFlowRecordFindFirstArgs) => flows.find(f => matches(f, where)),
      findMany: vi.fn(async ({ where, cursor, skip = 0, take }: Prisma.FinanceFlowRecordFindManyArgs) => {
        const rows = flows.filter(f => matches(f, where)).sort((a, b) => b.transactionAt.getTime() - a.transactionAt.getTime() || a.id.localeCompare(b.id));
        const from = (cursor ? rows.findIndex(f => f.id === cursor.id) : 0) + skip;
        return rows.slice(from, take === undefined ? undefined : from + take);
      }),
      count: async ({ where }: Prisma.FinanceFlowRecordCountArgs) => flows.filter(f => matches(f, where)).length,
      update: vi.fn(), create: vi.fn(async () => ({ ...first, id: randomUUID(), reversedFromFlowId: first.id })),
    },
    companyMember: { findFirst: async () => null }, auditTodoAlert: { create: vi.fn() }, domainOutboxEvent: { create: vi.fn() },
  };
  const prisma = { withTenant: (_: string, fn: (t: typeof tx) => unknown) => fn(tx) } as unknown as TenantPrismaService;
  const service = new FinanceService(prisma), excel = new FinanceExcelService(prisma, service);
  const reverse = (f: typeof first) => service.reverseFlow(tenant, f.id, randomUUID(), { version: f.version, reverseReason: `${prefix}核账` });
  async function check(keyword: string, expected: typeof first[], expectedRemark = masked) {
    for (const filters of [{ keyword }, { keyword, natureCode: 'NORMAL', cashierStatus: 'PENDING' }]) {
      const { items, total } = await service.listFlows(tenant, filters);
      expect(total).toBe(expected.length);
      expect(items.map(f => [f.id, f.tradeAmount, f.remark])).toEqual(expected.map(f => [f.id, f.tradeAmount.toFixed(2), expectedRemark]));
      const expense = expected.reduce((sum, f) => sum.plus(f.tradeAmount), money('0'));
      expect(await service.getFlowListSummary(tenant, filters)).toEqual({
        totalCount: total, incomeTotal: '0.00', expenseTotal: expense.toFixed(2), balance: expense.negated().toFixed(2),
      });
      for (const viewMode of ['items', 'summary']) {
        const { buffer } = await excel.exportFlowsExcel(tenant, { ...filters, viewMode });
        const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(XLSX.read(buffer).Sheets['第1页']);
        expect(rows.map(r => [r['财务流水号'], r['备注'], r['实付金额']])).toEqual(expected.map(f => [f.serialNumber, expectedRemark, f.tradeAmount.toNumber()]));
      }
    }
  }
  return { bill, bills, first, flows, logs, payment, voucher, unrelated, other, otherStore, tenant, service, tx, reverse, check };
}

describe('分期原流按可见原单查权', () => {
  it.each(['SELF', 'GROUP', 'STORE'] as const)('%s：四审级为空，同组他人付款可见；同店他组即使本人记日志仍不可见', async range => {
    const { first, other, check, reverse, tx } = setup(range);
    await check('', [first]);
    await check(first.serialNumber, [first]);
    await check('已付', [first]);
    await check(other.serialNumber, []);
    await expect(reverse(other)).rejects.toMatchObject({ status: 404 });
    expect(tx.financeBill.updateMany).not.toHaveBeenCalled();
  });
  it('仅匹配隐藏数字的关键词不能泄露行数；打开首期金额权后可查原文', async () => {
    const { first, tenant, bill, service, check } = setup();
    const detail = () => service.getBillDetail(tenant, bill.id);
    await check('20.00', []);
    expect((await detail()).flows).toMatchObject([{ id: first.id, billItemId: null, allocatedAmount: REDACTED_MONEY, remark: masked }]);
    tenant.fieldMaskingConfig.viewHouseDepositMoney = true;
    await check('20.00', [first], remark);
    expect((await detail()).flows).toMatchObject([{ id: first.id, billItemId: null, allocatedAmount: '-20.00', remark }]);
  });
  it('同日新旧命中跨页；同一原单付款跨两批，只按本批原流查证', async () => {
    const f = setup();
    // 中间 199 笔为他组同额付款；最后一笔为同一可见原单的第二笔。
    for (let i = 0; i < 198; ++i) {
      const payment = f.payment();
      f.flows.push(payment);
      f.logs.push(f.voucher(payment, f.unrelated));
    }
    const last = f.payment(), old = f.payment();
    last.tradeAmount = money('80.00');
    last.remark = `${prefix}已付80.00元`;
    old.auditorMemberId = f.tenant.memberId;
    const otherVisibleBill = { ...f.bill, id: randomUUID() };
    f.bills.push(otherVisibleBill);
    f.flows.push(last, old);
    f.logs.push(f.voucher(last, f.bill), f.voucher(old, otherVisibleBill));
    f.bill.realAmount = money('100.00');
    f.bill.debtAmount = money('0.00');
    f.bill.billStatus = 'SETTLED';
    const result = await f.service.listFlows(f.tenant, {}, 2, 1);
    expect([result.total, result.items.map(i => i.id)]).toEqual([3, [last.id]]);
    const ranges = f.tx.financialAuditLog.findMany.mock.calls.map(([args]) => args.where?.entityId);
    expect(ranges).toContainEqual({ in: f.flows.slice(0, 200).map(p => p.id) });
    expect(ranges).not.toContain(undefined);
    expect(ranges.every(ids => typeof ids === 'object' && Array.isArray(ids.in) &&
      ids.in.length <= 200 && !(ids.in.includes(f.first.id) && ids.in.includes(last.id)))).toBe(true);
    expect(ranges.length).toBeLessThanOrEqual(4);
    expect(ranges).toContainEqual({ in: [last.id, old.id] });
    const scopedBills = f.tx.financeBill.findMany.mock.calls.flatMap(([args]) =>
      [args.where?.AND].flat().filter(w => w?.realAmount).map(w => w!.id));
    expect(scopedBills).toEqual([{ in: [f.bill.id, f.unrelated.id] }, { in: [f.bill.id, otherVisibleBill.id] }]);
    await f.check('', [f.first, last, old]);
  });
  it('旧姓名投影与新行可见备注同时命中，排序去重后再截页', async () => {
    const f = setup();
    Object.assign(f.other, { auditorMemberId: f.tenant.memberId, remark: null, remarkTenantName: `${prefix}姓名`, remarkTemplate: '%n已付' });
    const rows = await f.service.listFlows(f.tenant, { keyword: '已付' }, 1, 1);
    expect([rows.total, rows.items.map(r => r.id)]).toEqual([2, [f.first.id]]);
  });
  it('新增原流备注先投影姓名再遮金额，完整姓名不能命中', async () => {
    const f = setup(), name = `${prefix}房客甲`;
    Object.assign(f.first, { remarkTenantName: name, remarkTemplate: '%n交款20.00元', remark: `${name}交款20.00元` });
    await f.check(name, []);
    await f.check('交款', [f.first], `${maskPersonName(name)}交款${REDACTED_MONEY}元`);
  });
  it('超过一批旧姓名投影时，不漏夹在其中的新增原流', async () => {
    const f = setup();
    for (let i = 0; i < 201; ++i) {
      const old = f.payment();
      Object.assign(old, { auditorMemberId: f.tenant.memberId, remark: null, remarkTenantName: `${prefix}姓名`, remarkTemplate: '%n已付' });
      f.flows.push(old);
    }
    f.first.transactionAt = new Date(date.getTime() - 1);
    const result = await f.service.listFlows(f.tenant, { keyword: '已付' }, 202, 1);
    expect([result.total, result.items.map(r => r.id)]).toEqual([202, [f.first.id]]);
    expect(await f.service.getFlowListSummary(f.tenant, { keyword: '已付' })).toMatchObject({ totalCount: 202, expenseTotal: '4040.00' });
  });
  it('新增授权仍受日期、支付方式和出纳状态筛选', async () => {
    const f = setup();
    for (const filters of [{ startDate: '2032-01-02' }, { endDate: '2031-12-31' }, { paymentMethodCode: 'wechat_pay' }, { cashierStatus: 'APPROVED' }]) {
      expect(await f.service.listFlows(f.tenant, { ...filters, keyword: f.first.serialNumber })).toEqual({ total: 0, items: [] });
    }
  });
  it.each(['另一可选门店', '异企业'] as const)('%s 按号查空，有操作权按 ID 也不能冲', async kind => {
    const f = setup('STORE');
    if (kind === '异企业') f.tenant.companyId = randomUUID();
    else f.tenant.workContextOptions!.context.currentWorkStoreId = f.otherStore;
    await f.check(f.first.serialNumber, []);
    await expect(f.reverse(f.first)).rejects.toMatchObject({ status: 404 });
    expect(f.tx.financeBill.updateMany).not.toHaveBeenCalled();
  });
  it.each([
    ['无证', f => f.logs.shift()], ['坏 UUID', f => { f.logs[0].afterState.billId = `${prefix}坏号`; }],
    ['错方向', f => { f.logs[0].afterState.tradeDirection = 'RECEIVABLE'; }],
    ['原流非应付', f => { f.first.tradeDirection = 'RECEIVABLE'; }],
    ['同流同单重证', f => f.logs.push(f.voucher(f.first, f.bill))],
    ['非正', f => { f.logs[0].deltaAmount = money('0'); }], ['毛额不等', f => { f.first.companyServiceFee = money('1'); }],
    ['同流另指他组', f => f.logs.push(f.voucher(f.first, f.unrelated))], ['缺流', f => f.flows.shift()],
    ['错店', f => { f.first.storeId = f.otherStore; }], ['原流已冲', f => { f.first.isReversed = true; }],
    ['派生流', f => { f.first.reversedFromFlowId = f.other.id; }], ['冲正性质', f => { f.first.natureCode = 'REVERSAL'; }], ['有分摊', f => {
      f.first.allocations.push({ bill: f.unrelated }); f.first._count.allocations = 1;
    }], ['作废', f => { f.bill.billStatus = 'CANCELLED'; }], ['无效', f => { f.bill.isInvalid = true; }],
    ['软删除', f => { f.bill.deletedAt = date; }], ['原单有费用行', f => f.bill.items.push({})],
    ['已付归零', f => { f.bill.realAmount = money('0'); }],
  ] satisfies [string, (f: ReturnType<typeof setup>) => void][])('%s 不授权', async (_, change) => {
    const f = setup();
    change(f);
    await f.check(f.first.serialNumber, []);
    await expect(f.reverse(f.first)).rejects.toMatchObject({ status: 404 });
    expect(f.tx.financeFlowRecord.update).not.toHaveBeenCalled();
  });
  it('新增授权仍校验原流版本；同键重放不能借原单读到范围外的冲正单', async () => {
    const f = setup(), key = randomUUID();
    const post = (version: number) => f.service.reverseFlow(f.tenant, f.first.id, key, { version, reverseReason: `${prefix}核账` });
    await expect(post(0)).rejects.toMatchObject({ status: 409, errorCode: 'VERSION_CONFLICT' });
    const reversal = f.payment();
    Object.assign(reversal, { idempotencyKey: key, reversedFromFlowId: f.first.id, natureCode: 'REVERSAL' });
    f.flows.push(reversal);
    await expect(post(1)).rejects.toMatchObject({ status: 404 });
    expect(f.tx.financeBill.updateMany).not.toHaveBeenCalled();
  });
  it('依原单红冲：锁后范围收回则 404；整单另有矛盾凭据则 409；有效时只冲 20', async () => {
    const moved = setup();
    moved.tx.$executeRaw.mockImplementation(() => { moved.bill.salesmanMemberId = randomUUID(); });
    await expect(moved.reverse(moved.first)).rejects.toMatchObject({ status: 404 });
    expect(moved.tx.$executeRaw).toHaveBeenCalled();
    expect(moved.tx.financeBill.updateMany).not.toHaveBeenCalled();
    const dirty = setup();
    dirty.logs.push(dirty.voucher(dirty.payment(), dirty.bill));
    await expect(dirty.reverse(dirty.first)).rejects.toMatchObject({ status: 409 });
    expect(dirty.tx.financeBill.updateMany).not.toHaveBeenCalled();
    const valid = setup();
    expect(await valid.reverse(valid.first)).toMatchObject({ reversedFromFlowId: valid.first.id });
    expect(valid.tx.financeBill.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: valid.bill.id }), data: expect.objectContaining({ realAmount: '0.00', debtAmount: '100.00' }),
    }));
  });
});

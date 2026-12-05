import { randomUUID } from 'node:crypto';
import { buildDefaultPositionCorePermissions } from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import { maskPersonName, REDACTED_MONEY } from '@mengine/domain-rules';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_VISIBLE_RANGE } from '../src/common/auth.guards';
import type { TenantContext } from '../src/common/tenant.context';
import type { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { FinanceService } from '../src/modules/finance/finance.service';

const prefix = '测试-勿用-';
const remark = `${prefix}已付20.00元`;
const maskedRemark = `${prefix}已付${REDACTED_MONEY}元`;
const money = (n: number) => new Prisma.Decimal(n);
type Stage = 'AUDIT' | 'REVIEW' | 'CASHIER';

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

function project(row: unknown, select?: object | null): unknown {
  if (!select || !row || typeof row !== 'object') return row;
  if (Array.isArray(row)) return row.map(r => project(r, select));
  return Object.fromEntries(Object.entries(select).map(([key, field]) => {
    const value = (row as Record<string, unknown>)[key];
    return [key, field === true ? value : project(value, field.select)];
  }));
}

function setup(range: TenantContext['dataRange'] = 'GROUP') {
  const companyId = randomUUID(), storeId = randomUUID(), otherStore = randomUUID(), cityId = randomUUID();
  const memberId: string = randomUUID(), groupId = randomUUID();
  const tenant: TenantContext = {
    companyId, storeId, cityId, memberId, groupId, userId: randomUUID(), sessionId: randomUUID(), requestId: randomUUID(),
    positionId: randomUUID(), displayName: `${prefix}经办`, phoneMasked: '', dataRange: range, isSuperManager: false,
    authCodes: ['finance:flow:view', 'finance:flow:audit', 'finance:flow:cashier_final'],
    fieldMaskingConfig: { viewHouseJoePrice: true, viewHouseDepositMoney: false },
    visibleRangePolicy: { ...DEFAULT_VISIBLE_RANGE, primaryScopeMode: range === 'STORE' ? 'SELF_RELATED' : 'ALL' },
    primaryVisibleStoreIds: [storeId, otherStore], workContextOptions: {
      canSelectCompany: false, canSelectCity: false, context: { workScopeMode: 'STORE', currentWorkStoreId: storeId, currentWorkCityId: cityId },
      stores: [storeId, otherStore].map(id => ({ id, cityId, storeName: `${prefix}门店`, cityName: `${prefix}城市` })),
    },
  };
  function payment(own: boolean) {
    const bill = { id: randomUUID(), companyId, storeId, billCode: `${prefix}${randomUUID()}`, billTerm: '第1期',
      counterpartyType: 'LANDLORD', tradeDirection: 'PAYABLE', sourceType: 'CONTRACT_CYCLE', billStatus: 'PARTIAL',
      deletedAt: null as Date | null, isInvalid: false, items: [] as object[], realAmount: money(20),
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
  const rows = (where?: Prisma.FinanceFlowRecordWhereInput) =>
    payments.map(p => p.flow).filter(f => f.companyId === tenant.companyId && matches(f, where ?? {}));
  const corePermissions = buildDefaultPositionCorePermissions(true);
  const tx = {
    $executeRaw: vi.fn(),
    $queryRaw: async (sql: Prisma.Sql) => payments.map(p => p.flow).filter(f => sql.values.includes(f.companyId) &&
      sql.values.includes(f.storeId) && !f.allocations.length && !f.isReversed && !f.reversedFromFlowId &&
      f.natureCode === 'NORMAL' && f.tradeDirection === 'PAYABLE' && logs.some(l => l.entityId === f.id))
      .map(f => ({ id: f.id, at: f.transactionAt.toISOString() })),
    positionRole: { findFirst: async () => ({ corePermissions }) },
    businessRuleConfig: { findFirst: async () => null },
    financeBill: { findMany: async ({ where, select }: Prisma.FinanceBillFindManyArgs) =>
      payments.map(p => p.bill).filter(r => matches(r, where)).map(r => project(r, select)),
      updateMany: vi.fn() },
    financeFlowAllocation: { findMany: async ({ where, select }: Prisma.FinanceFlowAllocationFindManyArgs) =>
      payments.flatMap(p => p.flow.allocations.map(a => ({ ...a, flowId: p.flow.id })))
        .filter(r => matches(r, where)).map(r => project(r, select)) },
    financialAuditLog: { findMany: vi.fn(async ({ where }: Prisma.FinancialAuditLogFindManyArgs) => logs.filter(r => matches(r, where))), create: vi.fn() },
    financeFlowRecord: {
      count: async ({ where }: Prisma.FinanceFlowRecordCountArgs) => rows(where).length,
      findFirst: async ({ where }: Prisma.FinanceFlowRecordFindFirstArgs) => rows(where)[0] ?? null,
      findMany: async ({ where, select }: Prisma.FinanceFlowRecordFindManyArgs) => rows(where).map(r => project(r, select)),
      update: vi.fn(async ({ where, data }: Prisma.FinanceFlowRecordUpdateArgs) => {
        const flow = rows(where)[0];
        if (!flow) throw new Error('更新目标不符');
        Object.assign(flow, data, { version: flow.version + 1 });
        // 实际 UPDATE 没有 include，只返回标量。分摊仍保留在下一次查权的数据中。
        return Object.fromEntries(Object.entries(flow).filter(([key]) => key !== 'allocations' && key !== '_count'));
      }),
    },
  };
  const service = new FinanceService({ withTenant: (_: string, work: (t: typeof tx) => unknown) => work(tx) } as unknown as TenantPrismaService);
  const single = (p = a, stage: Stage | 'FINAL_AUDIT' = 'AUDIT', version = p.flow.version) =>
    service.transitionFlowAuditStage(tenant, p.flow.id, { stage, version, decision: 'APPROVED' });
  const batch = (ids: string[], stage: Stage = 'AUDIT') =>
    service.batchTransitionFlowAudit(tenant, { flowIds: ids, targetStage: stage, decision: 'APPROVED' });
  return { a, b, other, payments, payment, logs, tenant, service, tx, single, batch, otherStore, corePermissions };
}

describe('无库：分期单审与批审原流范围', () => {
  const hidden = { tradeAmount: REDACTED_MONEY, companyServiceFee: REDACTED_MONEY,
    tenantServiceFee: REDACTED_MONEY, payeeServiceFee: REDACTED_MONEY };
  it.each(['分摊应收', '分摊应付', '无证', '坏证', '重证', '原单迁出'])('%s：同号双岗单审的四个金额逐键对照列表', async path => {
    const allocated = path.startsWith('分摊');
    const { a, service, tenant, logs, otherStore } = setup(allocated ? 'GROUP' : 'STORE');
    tenant.visibleRangePolicy.primaryScopeMode = 'ALL';
    const income = path === '分摊应收';
    const flag = income ? 'viewLeasePrice' : 'viewHouseJoePrice';
    tenant.fieldMaskingConfig = { viewLeasePrice: income, viewHouseJoePrice: !income, viewTenantsName: false };
    const limited: TenantContext = { ...tenant, userId: randomUUID(), memberId: randomUUID(), positionId: randomUUID(),
      fieldMaskingConfig: { ...tenant.fieldMaskingConfig, [flag]: false } };
    const name = `${prefix}租客`;
    if (allocated) {
      a.bill.tradeDirection = a.flow.tradeDirection = income ? 'RECEIVABLE' : 'PAYABLE';
      a.bill.counterpartyType = income ? 'TENANT' : 'LANDLORD';
      a.flow.allocations.push({ bill: a.bill, billId: a.bill.id });
      a.flow._count.allocations = 1;
      logs.shift();
      if (income) Object.assign(a.flow, { remark: `${name}收款`, remarkTemplate: '%n收款', remarkTenantName: name });
    } else if (path === '无证') logs.shift();
    else if (path === '坏证') a.receipt.afterState.billId = `${prefix}非凭据单号`;
    else if (path === '重证') logs.push(a.receipt);
    else a.bill.storeId = otherStore;

    // 单列非零手续费，确保有权回包不会互换三项费用。
    if (allocated) Object.assign(a.flow, { companyServiceFee: money(1.25), tenantServiceFee: money(2.50), payeeServiceFee: money(3.75) });
    const visible = { tradeAmount: '20.00', companyServiceFee: allocated ? '1.25' : '0.00',
      tenantServiceFee: allocated ? '2.50' : '0.00', payeeServiceFee: allocated ? '3.75' : '0.00' };
    let version = a.flow.version;
    for (const [actor, stage, amounts] of [[tenant, 'AUDIT', visible], [limited, 'REVIEW', hidden]] as const) {
      const identity = { id: a.flow.id, serialNumber: a.flow.serialNumber };
      expect((await service.listFlows(actor, { keyword: a.flow.serialNumber })).items).toMatchObject([{ ...identity, ...amounts, version }]);
      const reply = await service.transitionFlowAuditStage(actor, a.flow.id, { stage, decision: 'APPROVED', version });
      expect(reply).toMatchObject({ ...identity, version: version + 1, linkedBills: [], itemDetails: [],
        houseCode: null, counterpartyName: null, remark: income ? `${maskPersonName(name)}收款` : remark });
      expect(reply).toMatchObject(amounts);
      version = reply.version;
    }
  });
  it('岗位支出开关开、受保护收房价核心权关闭：无证旧流单审仍遮四项', async () => {
    const { a, tenant, logs, corePermissions, single } = setup();
    logs.shift();
    a.flow.auditorMemberId = tenant.memberId;
    corePermissions.WHOLE.landlordFields.purchasePrice = false;
    expect(await single()).toMatchObject(hidden);
  });
  it.each(['SELF', 'GROUP', 'STORE'] as const)('%s：未出纳按号可见，首次及经办人再次单审均按原单遮备注', async range => {
    const { a, service, tenant, single } = setup(range);
    expect((await service.listFlows(tenant, { keyword: a.flow.serialNumber, natureCode: 'NORMAL', cashierStatus: 'PENDING' })).items)
      .toMatchObject([{ id: a.flow.id, remark: maskedRemark, tradeAmount: '20.00' }]);
    expect(await single()).toMatchObject({ id: a.flow.id, auditStatus: 'APPROVED', tradeAmount: '20.00', remark: maskedRemark });
    tenant.fieldMaskingConfig.viewHouseJoePrice = false;
    expect(await single(a, 'REVIEW')).toMatchObject({ reviewStatus: 'APPROVED', remark: maskedRemark,
      tradeAmount: REDACTED_MONEY, companyServiceFee: REDACTED_MONEY, tenantServiceFee: REDACTED_MONEY, payeeServiceFee: REDACTED_MONEY });
  });
  it('按输入去重，只计可审两项；重复提交为零', async () => {
    const { a, b, other, batch, tx } = setup();
    const ids = [b.flow.id, other.flow.id, a.flow.id, b.flow.id, randomUUID()];
    expect(await batch(ids)).toEqual({ advancedCount: 2, errors: [] });
    expect(tx.financialAuditLog.create.mock.calls.map(([arg]) => arg.data.entityId)).toEqual([b.flow.id, a.flow.id]);
    expect(await batch(ids)).toEqual({ advancedCount: 0, errors: [] });
    expect(tx.financialAuditLog.create).toHaveBeenCalledTimes(2);
  });
  it('同一 UUID 的大小写是同一流，查权、判备注和批审去重一致', async () => {
    const { a, b, tenant, service, batch } = setup();
    expect(await service.transitionFlowAuditStage(tenant, a.flow.id.toUpperCase(), {
      stage: 'AUDIT', decision: 'APPROVED', version: a.flow.version,
    })).toMatchObject({ id: a.flow.id, remark: maskedRemark });
    expect(await batch([b.flow.id.toUpperCase(), b.flow.id])).toEqual({ advancedCount: 1, errors: [] });
    expect(await batch([b.flow.id.toUpperCase()], 'CASHIER')).toEqual({
      advancedCount: 0, errors: [{ flowId: b.flow.id.toUpperCase(), message: 'REVIEW must pass before CASHIER' }],
    });
  });
  it('按候选批核证，不按笔查或扫描旁单', async () => {
    const f = setup();
    const ids = Array.from({ length: 80 }, () => {
      const p = f.payment(true);
      f.payments.push(p);
      f.logs.push(p.receipt);
      return p.flow.id;
    });
    expect(await f.batch(ids)).toEqual({ advancedCount: ids.length, errors: [] });
    const queries = f.tx.financialAuditLog.findMany.mock.calls.map(([args]) => args.where!.entityId);
    expect(queries.length).toBeLessThanOrEqual(4);
    expect(queries.flatMap(q => typeof q === 'object' && Array.isArray(q.in) ? q.in : [q])).toEqual(ids);
  });
  it('目标待审但前置未过才入错误；单审区分版本冲突、跳级与前级驳回', async () => {
    const { a, b, other, single, batch, tx } = setup();
    await expect(single(a, 'AUDIT', 0)).rejects.toMatchObject({ status: 409, errorCode: 'VERSION_CONFLICT' });
    await expect(single(a, 'REVIEW')).rejects.toMatchObject({ status: 409, errorCode: 'STATE_TRANSITION_INVALID' });
    a.flow.auditStatus = 'REJECTED';
    await expect(single(a, 'REVIEW')).rejects.toMatchObject({ status: 409, errorCode: 'STATE_TRANSITION_INVALID' });
    b.flow.auditStatus = 'APPROVED';
    expect(await batch([a.flow.id, other.flow.id, b.flow.id], 'REVIEW')).toEqual({
      advancedCount: 1, errors: [{ flowId: a.flow.id, message: 'AUDIT must pass before REVIEW' }],
    });
    expect(tx.financeFlowRecord.update).toHaveBeenCalledTimes(1);
    expect(tx.financialAuditLog.create).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['无凭据', f => f.logs.shift()], ['坏单号', f => { f.a.receipt.afterState.billId = `${prefix}坏号`; }],
    ['错方向', f => { f.a.receipt.afterState.tradeDirection = 'RECEIVABLE'; }],
    ['零毛额', f => { f.a.receipt.deltaAmount = money(0); }], ['毛额不符', f => { f.a.flow.companyServiceFee = money(1); }],
    ['重证', f => f.logs.push(f.a.receipt)], ['重证指向他组', f => f.logs.push({ ...f.other.receipt, entityId: f.a.flow.id })],
    ['原流错店', f => { f.a.flow.storeId = f.otherStore; }], ['已冲', f => { f.a.flow.isReversed = true; }],
    ['冲正', f => { f.a.flow.natureCode = 'REVERSAL'; }], ['派生', f => { f.a.flow.reversedFromFlowId = f.b.flow.id; }],
    ['有费用行', f => f.a.bill.items.push({})], ['原单已删', f => { f.a.bill.deletedAt = new Date(); }],
    ['作废', f => { f.a.bill.billStatus = 'CANCELLED'; }], ['失效', f => { f.a.bill.isInvalid = true; }],
    ['无有效已付', f => { f.a.bill.realAmount = money(0); }],
    ['同店他组且本人记日志', f => { f.a.bill.housing.groupId = f.other.bill.housing.groupId; f.a.receipt.actorMemberId = f.tenant.memberId; }],
    ['切到另一可选店', f => { f.tenant.workContextOptions!.context.currentWorkStoreId = f.otherStore; }],
    ['异企业', f => { f.tenant.companyId = randomUUID(); }],
  ] satisfies [string, (f: ReturnType<typeof setup>) => void][])('%s 不新增查权', async (_, change) => {
    const f = setup();
    change(f);
    await expect(f.single()).rejects.toMatchObject({ status: 404 });
    expect(await f.batch([f.a.flow.id])).toEqual({ advancedCount: 0, errors: [] });
    expect(f.tx.financeFlowRecord.update).not.toHaveBeenCalled();
    expect(f.tx.financialAuditLog.create).not.toHaveBeenCalled();
  });
  it.each(['STORE', 'COMPANY'] as const)('%s 普通门店范围仍认本店，切店失权', async range => {
    const f = setup(range);
    f.tenant.visibleRangePolicy.primaryScopeMode = 'ALL';
    expect(await f.single(f.other)).toMatchObject({ auditStatus: 'APPROVED' });
    f.tenant.workContextOptions!.context.currentWorkStoreId = f.otherStore;
    await expect(f.single(f.other, 'REVIEW')).rejects.toMatchObject({ status: 404 });
    expect(await f.batch([f.a.flow.id])).toEqual({ advancedCount: 0, errors: [] });
  });
  it('GROUP 无允许组时只认本人关系；不把账头凭据用作显式终审授权', async () => {
    const f = setup();
    f.tenant.groupId = null;
    await expect(f.single()).rejects.toMatchObject({ status: 404 });
    f.a.bill.helperMemberId = f.tenant.memberId;
    await expect(f.single(f.a, 'FINAL_AUDIT')).rejects.toMatchObject({ status: 404 });
    expect(await f.single()).toMatchObject({ auditStatus: 'APPROVED' });
  });
  it.each(['老分摊', '旧审级人'])('%s 无账头凭据仍可推进', async path => {
    const f = setup();
    f.logs.length = 0;
    if (path === '老分摊') f.other.flow.allocations.push({ bill: f.a.bill, billId: f.a.bill.id });
    else f.other.flow.auditorMemberId = f.tenant.memberId;
    expect(await f.batch([f.other.flow.id])).toEqual({ advancedCount: 1, errors: [] });
  });
  it('待审但已冲、冲正，即使在旧范围也跳过', async () => {
    const { a, b, batch, tenant, tx } = setup();
    a.flow.auditorMemberId = b.flow.auditorMemberId = tenant.memberId;
    a.flow.isReversed = true;
    b.flow.natureCode = 'REVERSAL';
    expect(await batch([a.flow.id, b.flow.id])).toEqual({ advancedCount: 0, errors: [] });
    expect(tx.financeFlowRecord.update).not.toHaveBeenCalled();
    expect(tx.financialAuditLog.create).not.toHaveBeenCalled();
  });
  it('显式终审命中旧分摊时仍按分摊原单回写', async () => {
    const { a, other, single, tx } = setup();
    other.flow.allocations.push({ billId: a.bill.id, bill: a.bill });
    other.flow.cashierStatus = 'APPROVED';
    expect(await single(other, 'FINAL_AUDIT')).toMatchObject({ finalAuditStatus: 'APPROVED' });
    expect(tx.financeBill.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: { in: [a.bill.id] } }, data: { flowAuditStatus: 'APPROVED' },
    });
  });
});

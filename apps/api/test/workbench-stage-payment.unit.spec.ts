import { randomUUID } from 'node:crypto';
import { buildDefaultPositionCorePermissions } from '@mengine/contracts';
import { Prisma, type AuditTodoAlert } from '@mengine/database';
import { REDACTED_MONEY } from '@mengine/domain-rules';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_VISIBLE_RANGE } from '../src/common/auth.guards';
import type { TenantContext } from '../src/common/tenant.context';
import type { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { FinanceService } from '../src/modules/finance/finance.service';
import { GovernanceService } from '../src/modules/governance/governance.service';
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
    isSuperManager: false, dataRange: range, authCodes: ['finance:bill:view', 'finance:flow:view'], primaryVisibleStoreIds: [storeId, otherStore],
    fieldMaskingConfig: { viewHouseJoePrice: true, viewHouseDepositMoney: false, viewLeasePrice: true, viewTenantsDepositMoney: true },
    visibleRangePolicy: { ...DEFAULT_VISIBLE_RANGE, primaryScopeMode: 'ALL' },
    workContextOptions: { canSelectCompany: range === 'COMPANY', canSelectCity: false,
      context: { workScopeMode: 'STORE', currentWorkStoreId: storeId, currentWorkCityId: cityId },
      stores: [storeId, otherStore].map(id => ({ id, cityId, cityName: `${prefix}市`, storeName: `${prefix}店` })) },
  };
  const housingId = randomUUID();
  const bill = {
    id: randomUUID(), companyId, storeId, billTerm: '第1期', billStatus: 'PARTIAL', isInvalid: false, deletedAt: null,
    sourceType: 'CONTRACT_CYCLE', tradeDirection: 'PAYABLE', counterpartyType: 'LANDLORD',
    items: [] as { level2Code: string }[], tradeDate: at, createdAt: at, billCode: `${prefix}首期`,
    billPeriodStart: null as Date | null, isBadDebt: false,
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
      allocations: [] as { bill: typeof bill; billId?: string; billItem?: { billId: string } }[], _count: { allocations: 0 },
      tradeAmount: money(amount), companyServiceFee: money('0'),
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
  const bills = [bill, unrelated];
  const corePermissions = buildDefaultPositionCorePermissions(true);
  const empty = { findMany: async () => [] };
  const alerts: AuditTodoAlert[] = [];
  const tx = {
    room: empty, housing: empty, contractTreaty: empty, smartDevice: empty, repairWorkOrder: empty, approvalInstance: empty,
    auditTodoAlert: {
      findMany: async ({ where }: Prisma.AuditTodoAlertFindManyArgs) => alerts.filter(a => matches(a, where)),
      findUnique: async ({ where }: Prisma.AuditTodoAlertFindUniqueArgs) => alerts.find(a => matches(a, where)),
      update: async ({ where, data }: Prisma.AuditTodoAlertUpdateArgs) => Object.assign(alerts.find(a => matches(a, where))!, data),
    },
    roomMemoReminder: empty, reserveHousing: empty, reserveCustomer: empty, weChatComplain: empty,
    wechatHouseListing: empty, systemAnnouncement: empty, companyMember: empty, roomDeliveryAsset: empty,
    userViewPreference: { findFirst: async () => null }, businessRuleConfig: { findFirst: async () => null },
    positionRole: { findFirst: async () => ({ corePermissions }) },
    financeBill: { findMany: async ({ where }: Prisma.FinanceBillFindManyArgs) => bills.filter(b => matches(b, where)) },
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
  const finance = new FinanceService(prisma);
  const service = new WorkbenchService(prisma, finance);
  const governance = new GovernanceService(prisma, finance);
  async function check(expense: string, count: number, income = '0.00') {
    const { flowStats, profitStats } = (await service.getOverview(tenant)).financeAnalytics;
    const net = [expense, income].includes(REDACTED_MONEY) ? REDACTED_MONEY : money(income).minus(expense).toFixed(2);
    expect({ flowStats, profitStats }).toEqual({
      flowStats: { totalCount: count, incomeAmount: income, payoutAmount: expense, netFlowAmount: net },
      profitStats: { totalIncome: income, totalExpense: expense, netProfit: net },
    });
  }
  return { check, tenant, otherStore, bill, unrelated, flow, flows, pay, reverse, logs, voucher, tx, withTenant,
    transfer, transfers, transferLogs, transactionPairs, view, bills, corePermissions, alerts, governance,
    overview: (opts?: Parameters<typeof service.getOverview>[1]) => service.getOverview(tenant, opts) };
}

const reason = '测试-勿用：票面100.00，已付20.00，付款方式录错';
const originalTitle = `资金流水 ${prefix}首付 发生反平账冲正 (20.00 元)，原因：${reason}`;
const paidTitle = '资金流水已红冲（实付 20.00 元）';
const safeTitle = '资金流水已红冲';

function reversalFixture() {
  const f = fixture('COMPANY'), flow = f.pay();
  f.reverse(flow);
  f.bill.realAmount = money('0');
  f.bill.debtAmount = money('100');
  f.tenant.fieldMaskingConfig.viewHouseDepositMoney = true;
  const alert = { id: randomUUID(), companyId: f.tenant.companyId, alertType: 'FLOW_REVERSED', severity: 'CRITICAL',
    entityType: 'FinanceFlowRecord', entityId: String(flow.id), summaryText: originalTitle, amountInvolved: money('20'),
    targetMemberId: f.tenant.memberId, isAcknowledged: false, acknowledgedById: null, acknowledgedAt: null, createdAt: at };
  f.alerts.push(alert);
  async function checkTodo(title: string, amount: string, hasReason: boolean) {
    const { todos } = await f.overview();
    const row = (alert.isAcknowledged ? todos.read : todos.unread).find(t => t.id === alert.id);
    expect(row?.title).toBe(title);
    expect(row?.amount).toBe(amount);
    expect(row?.title.includes(reason)).toBe(hasReason);
    const list = await f.governance.listAuditAlerts(f.tenant, alert.isAcknowledged);
    const item = list.find(a => a.id === alert.id);
    expect(item?.summaryText).toBe(title);
    expect(item?.amountInvolved).toBe(amount);
    expect(item?.summaryText.includes(reason)).toBe(hasReason);
    expect(alert.summaryText).toBe(originalTitle);
  }
  return { ...f, flow, alert, checkTodo };
}

describe('无库：红冲待办按原流与全部原单分别授权', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(at); });
  afterEach(() => { vi.useRealTimers(); });

  it.each([
    ['超管', originalTitle, '20.00', true], ['全权普通人', originalTitle, '20.00', true],
    ['finance:flow:view', safeTitle, REDACTED_MONEY, false], ['finance:bill:view', paidTitle, '20.00', false],
    ['viewLeasePrice', originalTitle, '20.00', true], ['viewTenantsDepositMoney', originalTitle, '20.00', true],
    ['viewHouseDepositMoney', paidTitle, '20.00', false], ['viewHouseJoePrice', safeTitle, REDACTED_MONEY, false],
    ['两码齐、字段全关', safeTitle, REDACTED_MONEY, false],
  ] as const)('同一房东首期：%s 的未读／已读标题、结构化实付、原因', async (mode, title, amount, hasReason) => {
    const { tenant, alert, checkTodo, governance } = reversalFixture();
    tenant.authCodes = tenant.authCodes.filter(code => code !== mode);
    if (mode === '超管' || mode === '两码齐、字段全关') {
      tenant.isSuperManager = mode === '超管';
      tenant.fieldMaskingConfig = {};
      if (tenant.isSuperManager) tenant.authCodes = [];
    } else if (mode in tenant.fieldMaskingConfig) tenant.fieldMaskingConfig = { ...tenant.fieldMaskingConfig, [mode]: false };
    await checkTodo(title, amount, hasReason);
    const acknowledged = await governance.acknowledgeAuditAlert(tenant, alert.id);
    expect(acknowledged).toMatchObject({ id: alert.id, isAcknowledged: true, summaryText: title, amountInvolved: amount });
    expect(acknowledged.summaryText.includes(reason)).toBe(hasReason);
    await checkTodo(title, amount, hasReason);
  });

  it.each(['切店', '跨企业原流', '错实体', '缺原流', '未红冲', '冲正子流', '快照冲突', '空快照'])(
    '%s：即使超管也不能核实该笔实付', async mode => {
      const f = reversalFixture();
      f.tenant.isSuperManager = true;
      if (mode === '切店') f.view(f.otherStore);
      if (mode === '跨企业原流') f.flow.companyId = randomUUID();
      if (mode === '错实体') f.alert.entityType = 'FinanceBill';
      if (mode === '缺原流') f.alert.entityId = randomUUID();
      if (mode === '未红冲') f.flow.isReversed = false;
      if (mode === '冲正子流') { f.flow.natureCode = 'REVERSAL'; f.flow.reversedFromFlowId = randomUUID(); }
      if (mode === '快照冲突') f.alert.amountInvolved = money('100');
      if (mode === '空快照') f.alerts[0].amountInvolved = null;
      await f.checkTodo(safeTitle, REDACTED_MONEY, false);
    });

  it.each(['缺证', '重证', '毛额冲突', '原单迁出', '缺原单', '分摊与凭据并存'])(
    '%s：已核实原流仍保留实付', async mode => {
      const f = reversalFixture();
      if (mode === '缺证') f.logs.length = 0;
      if (mode === '重证') f.logs.push(f.logs[0]);
      if (mode === '毛额冲突') f.flow.companyServiceFee = money('1');
      if (mode === '原单迁出') f.transfer();
      if (mode === '缺原单') f.bills.shift();
      if (mode === '分摊与凭据并存') f.flow.allocations.push({ bill: f.bill, billId: f.bill.id });
      await f.checkTodo(paidTitle, '20.00', false);
    });

  it('同笔实收跨两张分摊原单，只有两单均可见才回显原因', async () => {
    const f = reversalFixture();
    f.logs.length = 0;
    f.flow.tradeDirection = 'RECEIVABLE';
    for (const bill of f.bills) {
      Object.assign(bill, { sourceType: 'MANUAL_ENTRY', tradeDirection: 'RECEIVABLE', billTerm: null });
      f.flow.allocations.push({ billId: bill.id, bill, billItem: { billId: bill.id } });
    }
    f.unrelated.items.push({ level2Code: 'deposit' });
    await f.checkTodo(originalTitle, '20.00', true);
    f.tenant.fieldMaskingConfig.viewTenantsDepositMoney = false;
    await f.checkTodo('资金流水已红冲（实收 20.00 元）', '20.00', false);
    f.tenant.fieldMaskingConfig.viewTenantsDepositMoney = true;
    f.unrelated.storeId = f.otherStore;
    await f.checkTodo('资金流水已红冲（实收 20.00 元）', '20.00', false);
  });
});

describe('无库：工作台同号按金额来源投影', () => {
  const mask = REDACTED_MONEY;
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(at); });
  afterEach(() => { vi.useRealTimers(); });

  for (const sample of ['房东首期', '租客租金', '退定金', '定金应收'] as const) {
    it.each(['全权普通人', '超管', '缺流水码', '缺账单码', '缺租金', '缺租押', '缺首押', '缺收购价', '企业无字段权'])(
      `${sample}：%s 的两卡、月卡、到期金额、命中桶、明细和累计定金`, async mode => {
        const f = fixture(), { tenant, bill } = f;
        const recv = sample === '租客租金' || sample === '定金应收';
        const earnest = sample === '退定金' || sample === '定金应收';
        tenant.fieldMaskingConfig = { viewHouseJoePrice: mode !== '缺收购价', viewHouseDepositMoney: mode !== '缺首押',
          viewLeasePrice: mode !== '缺租金', viewTenantsDepositMoney: mode !== '缺租押' };
        if (mode === '缺流水码') tenant.authCodes = ['finance:bill:view'];
        if (mode === '缺账单码') tenant.authCodes = ['finance:flow:view'];
        if (mode === '企业无字段权' || mode === '超管') {
          tenant.isSuperManager = mode === '超管';
          tenant.dataRange = 'COMPANY';
          tenant.fieldMaskingConfig = {};
          if (tenant.isSuperManager) tenant.authCodes = [];
        }
        f.unrelated.storeId = f.otherStore;
        if (recv || earnest) Object.assign(bill, { sourceType: earnest ? 'DEPOSIT_EARNEST' : 'MANUAL_ENTRY',
          billTerm: sample, tradeDirection: recv ? 'RECEIVABLE' : 'PAYABLE', counterpartyType: 'TENANT' });
        if (earnest) Object.assign(bill, { receivableAmount: money('80'), realAmount: money('0') });
        else if (recv) {
          const flow = f.flow('20');
          flow.tradeDirection = 'RECEIVABLE';
          flow.allocations.push({ bill });
          flow._count.allocations = 1;
          f.flows.push(flow);
        } else f.pay();
        const hideFlow = ['缺流水码', '企业无字段权', recv ? '缺租金' : '缺收购价'].includes(mode);
        const hideBill = ['缺账单码', '企业无字段权', recv || earnest ? '缺租金' : '缺收购价',
          earnest ? '缺租押' : sample === '房东首期' ? '缺首押' : ''].includes(mode);
        const actual = earnest ? '0.00' : hideFlow ? mask : '20.00';
        await f.check(recv ? '0.00' : actual, earnest ? 0 : 1, recv ? actual : '0.00');
        const { kpis, financeAnalytics: a } = await f.overview();
        const debt = hideBill ? mask : '80.00';
        expect(recv ? a.monthReceivable : a.monthPayable).toEqual({
          total: hideBill ? mask : earnest ? '80.00' : '100.00', settled: hideBill ? mask : earnest ? '0.00' : '20.00',
          unsettled: debt, badDebt: '0.00',
        });
        expect(recv ? kpis.dueReceivableAmount : kpis.duePayableAmount).toBe(debt);
        expect(recv ? a.dueReceivableAging : a.duePayableAging).toEqual({
          totalAmount: debt, todayAmount: debt, d1_3Amount: '0.00', d4_10Amount: '0.00', d10plusAmount: '0.00',
        });
        expect(recv ? a.reminderLists.dueRecv : a.reminderLists.duePay).toMatchObject([{ id: bill.id, amount: debt }]);
        expect(a.depositStats).toMatchObject({ earnestTotal: earnest ? debt : '0.00', earnestBillCount: earnest ? 1 : 0 });
      });
  }

  it('去掉流水查看码，收入80与支出20分属两侧，两个非空侧和净额均遮', async () => {
    const f = fixture();
    const income = f.flow('80.00');
    Object.assign(income, { tradeDirection: 'RECEIVABLE', auditorMemberId: f.tenant.memberId });
    f.flows.push(income);
    f.pay();
    await f.check('20.00', 2, '80.00');
    f.tenant.authCodes = ['finance:bill:view'];
    await f.check(mask, 2, mask);
  });

  it.each(['RECEIVABLE', 'PAYABLE'])('%s：逐桶混合、坏账、未来窗口和交易／有效月分开', async direction => {
    const f = fixture(), recv = direction === 'RECEIVABLE';
    f.bills.length = 0;
    f.tenant.fieldMaskingConfig.viewTenantsDepositMoney = false;
    const date = (offset: number) => new Date(at.getTime() + offset * 86400000);
    function add(day: number, hidden: boolean, overrides: Partial<typeof f.bill> = {}) {
      const bill = { ...f.bill, id: randomUUID(), tradeDirection: direction, tradeDate: date(day),
        sourceType: recv ? 'MANUAL_ENTRY' : 'CONTRACT_CYCLE', billTerm: !recv && hidden ? '第1期' : '第2期',
        items: hidden && recv ? [{ level2Code: 'deposit' }] : [],
        counterpartyType: recv ? 'TENANT' : 'LANDLORD', ...overrides };
      f.bills.push(bill);
      return bill.id;
    }
    const visible = add(0, false), hidden = add(0, true, { isBadDebt: true });
    for (const day of [-1, -3, -4, -10, -11]) add(day, day === -3 || day === -11);
    add(1, false); add(4, true); add(7, false); add(8, true);
    add(31, true, { billPeriodStart: date(61) }); // 交易月 2 月，有效月 3 月
    add(91, false); // 4 月，无有效日，回退交易月
    add(151, false, { billPeriodStart: date(152) }); // 交易月末日 5 月 31 日，有效月越过窗口
    add(160, true, { billPeriodStart: date(91) }); // 交易月不在窗内
    const { financeAnalytics: a, kpis } = await f.overview({ futureRecvDays: 7, futurePayDays: 7 });
    expect((recv ? a.monthReceivable : a.monthPayable).badDebt).toBe(mask);
    const aging = { totalAmount: mask, d1_3Amount: mask, d4_10Amount: '160.00', d10plusAmount: mask };
    expect(recv ? a.dueReceivableAging : a.duePayableAging).toEqual({ ...aging, todayAmount: mask });
    expect(recv ? a.overdueTenantAging : a.overdueLandlordAging).toEqual({ ...aging, todayAmount: '0.00' });
    expect(recv ? kpis.overdueTenantDebtAmount : kpis.overdueLandlordDebtAmount).toBe(mask);
    if (recv) expect(a.reminderLists.overdueTenant.map(b => b.amount)).toEqual(['80.00', mask, '80.00', '80.00', mask]);
    const due = recv ? a.reminderLists.dueRecv : a.reminderLists.duePay;
    expect(due.find(r => r.id === visible)?.amount).toBe('80.00');
    expect(due.find(r => r.id === hidden)?.amount).toBe(mask);
    expect(recv ? kpis.futureReceivableAmount : kpis.futurePayableAmount).toBe(mask);
    expect((recv ? a.reminderLists.futureRecv : a.reminderLists.futurePay).map(r => r.amount)).toEqual(['80.00', mask, '80.00']);
    const days = recv ? a.future4DaysRecv : a.future4DaysPay;
    expect(days.total).toBe(mask);
    expect(days.days.map(d => d.amount)).toEqual(['80.00', '0.00', '0.00', mask]);
    expect((recv ? a.future4MonthsRecv : a.future4MonthsPay).map(m => [m.byTradeDate, m.byValidDate]))
      .toEqual([[mask, 0], [0, mask], [80, 80], [80, 0]]);
  });
  it.each([4, 7, 15, 30])('未来 %i 天：可选窗口末日的受限行污染汇总，次日不贡献', async limit => {
    const f = fixture();
    f.tenant.fieldMaskingConfig.viewTenantsDepositMoney = false;
    const day = (offset: number) => new Date(at.getTime() + offset * 86400000);
    f.bill.tradeDate = day(limit);
    const recv = { ...f.bill, id: randomUUID(), tradeDirection: 'RECEIVABLE', sourceType: 'MANUAL_ENTRY', items: [{ level2Code: 'deposit' }] };
    f.bills.push(recv);
    const opts = { futureRecvDays: limit, futurePayDays: limit };
    const within = await f.overview(opts);
    expect([within.kpis.futureReceivableAmount, within.kpis.futurePayableAmount]).toEqual([mask, mask]);
    expect(within.financeAnalytics.reminderLists.futureRecv).toMatchObject([{ id: recv.id, amount: mask }]);
    expect(within.financeAnalytics.reminderLists.futurePay).toMatchObject([{ id: f.bill.id, amount: mask }]);
    recv.tradeDate = f.bill.tradeDate = day(limit + 1);
    const outside = await f.overview(opts);
    expect([outside.kpis.futureReceivableAmount, outside.kpis.futurePayableAmount]).toEqual(['0.00', '0.00']);
    expect(outside.financeAnalytics.reminderLists).toMatchObject({ futureRecv: [], futurePay: [] });
  });
  it('仅明细有押金信号：随原查询带出科目和备注，各桶复用，不按行另查', async () => {
    const f = fixture();
    Object.assign(f.bill, { tradeDirection: 'RECEIVABLE', counterpartyType: 'TENANT', sourceType: 'MANUAL_ENTRY', billTerm: null });
    f.tenant.fieldMaskingConfig.viewTenantsDepositMoney = false;
    const read = vi.spyOn(f.tx.financeBill, 'findMany');
    for (const item of [{ remark: `${prefix}押金` }, { feeSubject: { subjectName: `${prefix}押金` } }]) {
      Object.assign(f.bill, { items: [item] });
      const { financeAnalytics: a } = await f.overview();
      expect(a.monthReceivable.total).toBe(mask);
      expect(a.reminderLists.dueRecv).toMatchObject([{ id: f.bill.id, amount: mask }]);
      expect(read).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledWith(expect.objectContaining({ include: expect.objectContaining({
        items: { select: { level2Code: true, remark: true, feeSubject: { select: { subjectName: true } } } },
      }) }));
      read.mockClear();
    }
  });

  it('房东逾期应收计入两个欠款 KPI，仅进入房东账龄；首页排除的单不污染统计', async () => {
    const f = fixture();
    Object.assign(f.bill, { tradeDirection: 'RECEIVABLE', tradeDate: new Date(at.getTime() - 86400000) });
    f.tenant.fieldMaskingConfig.viewLeasePrice = false;
    const { kpis, financeAnalytics: a } = await f.overview();
    expect([kpis.overdueTenantDebtAmount, kpis.overdueLandlordDebtAmount, a.overdueLandlordAging.d1_3Amount]).toEqual([mask, mask, mask]);
    expect(a.overdueTenantAging.totalAmount).toBe('0.00');
    expect(a.reminderLists.overdueTenant).toEqual([]);
    expect((await f.overview({ role: 'sales' })).kpis.overdueTenantDebtAmount).toBe('0.00');
  });
  it('字段开但核心未授：本人匹配仅影响该单，不给流水授予方向权', async () => {
    const f = fixture();
    f.corePermissions.WHOLE.landlordFields.purchasePrice = false;
    f.tenant.fieldMaskingConfig.viewHouseDepositMoney = true;
    const flow = f.pay();
    await f.check(mask, 1);
    flow.auditorMemberId = f.tenant.memberId;
    await f.check(mask, 1);
    expect((await f.overview()).financeAnalytics.monthPayable.total).toBe(mask);
    f.bill.salesmanMemberId = f.tenant.memberId;
    expect((await f.overview()).financeAnalytics.monthPayable.total).toBe('100.00');
  });
});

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

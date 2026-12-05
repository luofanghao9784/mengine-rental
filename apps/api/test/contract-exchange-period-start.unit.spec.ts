import { describe, expect, it, vi } from 'vitest';
import { AUTH_CODES } from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import { toMoneyStr } from '@mengine/domain-rules';
import { reconcileExchangeCycleBills } from '../src/modules/contract/exchange-cycle-bills';
import { ContractService } from '../src/modules/contract/contract.service';
import type { TenantContext } from '../src/common/tenant.context';
import type { TenantPrismaService } from '../src/common/tenant-prisma.service';

const day = (s: string) => new Date(`${s}T00:00:00Z`);
const money = (amount: string | number) => new Prisma.Decimal(amount);
const exchangeDate = '2026-11-13';
const same = day(exchangeDate);
const later = day('2026-11-14');
const earlier = day('2026-10-13');
const storeA = '测试-勿用-A店';
const storeB = '测试-勿用-B店';
const storeBOperator = {
  memberId: '测试-勿用-B店经办人', storeId: storeB, dataRange: 'STORE', isSuperManager: false,
  authCodes: [AUTH_CODES.CONTRACT_TREATY_CHECKOUT],
} satisfies Partial<TenantContext>;

function line(code: string, amount: number, periodStart: Date | null) {
  return {
    id: `测试-勿用-${code}`, level1Code: '121', level2Code: code, tradeDirection: 'RECEIVABLE', periodStart, periodEnd: null as Date | null,
    companyId: '测试-勿用-企业', billId: '测试-勿用-账单', currentRefundContractId: null as string | null,
    feeSubject: { groupCode: '121', subjectCode: code, subjectName: code },
    amount: money(amount), realAmount: money(0), couponMoney: money(0), earnestMoney: money(0), discountMoney: money(0),
    rentFreeMoney: money(0), lateMoney: money(0), reductionLateMoney: money(0), arrearsCarryMoney: money(0), unfinanceMoney: money(0),
  };
}

function oldBill(items = [line('rent', 3000, same)], billPeriodStart: Date | null = null) {
  const total = items.reduce((sum, i) => sum.plus(i.amount), money(0));
  return {
    id: '测试-勿用-账单', companyId: '测试-勿用-企业', deletedAt: null, billCode: '测试-勿用-原单号', version: 7, items, billPeriodStart, billPeriodEnd: null as Date | null, tradeDate: later,
    storeId: storeB, contractId: '测试-勿用-旧约', sourceType: 'CONTRACT_CYCLE', tradeDirection: 'RECEIVABLE', counterpartyType: 'TENANT',
    billStatus: 'PENDING', receivableAmount: total, debtAmount: total, realAmount: money(0),
    serviceFeeAmount: money(0), lateFeeAmount: money(0), overdueDays: 0, isOverdue: false, isInvalid: false, isBadDebt: false, isFrozen: false,
    flowAllocations: [] as { id: string }[], invoiceRecords: [] as { id: string }[],
    housing: { businessType: 'WHOLE' },
  };
}
type Bill = ReturnType<typeof oldBill>;
type Stage = { generatedBillId: string | null; startDate: Date; endDate?: Date; stageAmount?: Prisma.Decimal };

function receipt(bill: Bill, itemId: string, amount: number) {
  const id = `测试-勿用-收款-${amount}`;
  return {
    id: `测试-勿用-分摊-${amount}`, flowId: id, companyId: bill.companyId, billId: bill.id, billItemId: itemId,
    allocatedAmount: money(amount),
    flow: { id, companyId: bill.companyId, tradeDirection: 'RECEIVABLE', natureCode: 'NORMAL', isReversed: false,
      reversedFromFlowId: null as string | null, couponApplied: money(0), earnestApplied: money(0),
      tradeAmount: money(amount), companyServiceFee: money(0), _count: { allocations: 1 } },
  };
}

function zeroRentBill(paid: boolean) {
  const bill = oldBill([line('rent', 0, same), line('deposit', 80, null)], same);
  const stage = { generatedBillId: bill.id, startDate: same, stageAmount: money(0), freeRentDays: 0 };
  const other = bill.items[1];
  const payments = paid ? [receipt(bill, other.id, 30), receipt(bill, other.id, 50)] : [];
  if (paid) {
    bill.billStatus = 'SETTLED';
    bill.realAmount = other.realAmount = money(80);
    bill.debtAmount = money(0);
    bill.flowAllocations.push(...payments);
  }
  return { bill, stage, payments };
}

function settledMainDeposit(amount: number, hasReceipt: boolean) {
  const bill = { ...oldBill([line('deposit', amount, same)], same), id: '测试-勿用-押金单', billTerm: '押金' };
  bill.billStatus = 'SETTLED';
  bill.realAmount = bill.receivableAmount;
  bill.debtAmount = money(0);
  const item = bill.items[0];
  Object.assign(item, { id: '测试-勿用-主押金行', billId: bill.id, companyId: bill.companyId, realAmount: bill.realAmount });
  if (hasReceipt) {
    const receipt = {
      id: '测试-勿用-押金分摊', companyId: bill.companyId, billId: bill.id, billItemId: item.id,
      flowId: '测试-勿用-流水', allocatedAmount: money(amount),
      flow: { companyId: bill.companyId, tradeDirection: 'RECEIVABLE', natureCode: 'NORMAL', isReversed: false },
    };
    bill.flowAllocations.push(receipt);
  }
  return bill;
}

function balances(b: Bill) {
  return [b.billStatus, b.version, toMoneyStr(b.receivableAmount), toMoneyStr(b.realAmount), toMoneyStr(b.debtAmount),
    b.items.map((i) => [i.id, toMoneyStr(i.amount), toMoneyStr(i.realAmount)])];
}

// 夹具中的公司/单店范围只用到门店、软删除和记录 ID，按查询中的 AND 逐项匹配。
type ScopeWhere = { AND?: ScopeWhere[]; storeId?: string | { equals: string }; deletedAt?: null; id?: string };
function matchesScope(row: { storeId: string; deletedAt: null; id: string }, where: ScopeWhere): boolean {
  const { storeId, deletedAt, id, AND = [] } = where;
  return (storeId === undefined || row.storeId === (typeof storeId === 'string' ? storeId : storeId.equals)) &&
    (deletedAt === undefined || row.deletedAt === deletedAt) && (id === undefined || row.id === id) &&
    AND.every(part => matchesScope(row, part));
}

// 运行实际 exchangeContract；内存账本同时支持基线的日期批量更新和按单号/版本的更新。
function fixture(bills: Bill[], stages: Stage[] = [], { actor, staleId }: { actor?: Partial<TenantContext>; staleId?: string } = {}) {
  const companyId = '测试-勿用-企业';
  const oldRoom = { id: '测试-勿用-原房', storeId: storeB, deletedAt: null, leaseState: 'LEASED' };
  const targetRoom = { id: '测试-勿用-新房', storeId: storeB, deletedAt: null, leaseState: 'VACANT', housing: { community: {} } };
  const parent = { id: '测试-勿用-旧约', companyId, storeId: storeB, deletedAt: null, lifecycleVersion: 2, roomId: oldRoom.id, contractStatus: 'ACTIVE', rentType: 'TENANT_RECEIVABLE',
    contractEnd: day('2026-12-31'), contractStart: earlier, rentPrice: money(3000), priceUnit: 'PER_MONTH', depositMoney: money(0), version: 3, contractNature: null as string | null };
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue(bills.filter(b => b.contractId === parent.id).map(({ id }) => ({ id }))),
    $executeRaw: vi.fn().mockResolvedValue(1),
    contractTreaty: { findFirst: vi.fn(({ where }: { where: ScopeWhere }) => matchesScope(parent, where) ? parent : null),
      update: vi.fn(), create: vi.fn().mockResolvedValue({ id: '测试-勿用-新约' }) },
    room: { findFirst: vi.fn(({ where }: { where: ScopeWhere }) => [oldRoom, targetRoom].find(room => matchesScope(room, where)) ?? null),
      updateMany: vi.fn(), update: vi.fn() },
    businessRuleConfig: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
    financeBill: {
      findMany: vi.fn(({ where: { id } }: { where: { id?: { in: string[] } } }) =>
        id ? bills.filter(b => id.in.includes(b.id)) : bills),
      findFirst: vi.fn(({ where: { AND, OR, id, contractId } }: { where: { AND?: ScopeWhere[]; OR?: unknown; id?: string; contractId?: { in: string[] } } }) => {
        if (AND) return bills.find(b => AND.every(part => matchesScope(b, part))) ?? null;
        if (contractId) return bills.find(b => contractId.in.includes(b.contractId) && b.debtAmount.gt(0));
        if (OR) return bills.find(b => b.sourceType === 'CHECKOUT_SETTLEMENT' || b.tradeDirection === 'PAYABLE');
        return bills.find(b => b.id === id) ?? null;
      }),
      updateMany: vi.fn(({ where, data }: { where: { id?: string; version?: number; OR?: [{ billPeriodStart: { gt: Date } }, unknown] }; data: {
        billStatus?: string; receivableAmount?: string; debtAmount?: string; version: { increment: number };
      } }) => {
        const after = where.OR?.[0].billPeriodStart.gt;
        const matches = after ? bills.filter((b) => b.billStatus === 'PENDING' && (b.billPeriodStart ?? b.tradeDate) > after)
          : bills.filter((b) => b.id === where.id && b.version === where.version && b.id !== staleId);
        for (const b of matches) {
          if (data.billStatus) b.billStatus = data.billStatus;
          if (data.debtAmount !== undefined) b.debtAmount = money(data.debtAmount);
          if (data.receivableAmount !== undefined) b.receivableAmount = money(data.receivableAmount);
          b.version += data.version.increment;
        }
        return { count: matches.length };
      }),
    },
    financeBillItem: {
      updateMany: vi.fn(({ where, data }: { where: { billId: string; id: string | { in: string[] }; currentRefundContractId?: string | null };
        data: { amount?: string; currentRefundContractId?: string } }) => {
        const items = bills.find((b) => b.id === where.billId)?.items.filter((i) => typeof where.id === 'string'
          ? where.id === i.id && where.currentRefundContractId === i.currentRefundContractId : where.id.in.includes(i.id)) ?? [];
        for (const i of items) {
          if (data.amount !== undefined) i.amount = money(data.amount);
          if (data.currentRefundContractId) i.currentRefundContractId = data.currentRefundContractId;
        }
        return { count: items.length };
      }),
    },
    financeFlowAllocation: { findMany: vi.fn(({ where }: { where: { OR: [{ billId: string }, { billItemId: { in: string[] } }] } }) =>
      bills.flatMap(b => b.flowAllocations).filter(a => 'billId' in a && (a.billId === where.OR[0].billId ||
        ('billItemId' in a && where.OR[1].billItemId.in.includes(String(a.billItemId)))))) },
    lockPasswordAuth: { updateMany: vi.fn() }, contractRentStage: { findMany: vi.fn().mockResolvedValue(stages), create: vi.fn() },
    financialAuditLog: { create: vi.fn(), findFirst: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
    approvalInstance: { findFirst: vi.fn() },
  };
  const prisma = { withTenant: async (_id: string, run: (t: typeof tx) => Promise<unknown>) => {
    const originals = bills.map((b) => ({ ...b, items: b.items.map((i) => ({ ...i })) }));
    try { return await run(tx); } catch (e) {
      bills.forEach((b, index) => Object.assign(b, originals[index]));
      throw e;
    }
  } };
  const service = new ContractService(prisma as unknown as TenantPrismaService);
  const generateBills = vi.spyOn(service as unknown as { generateScheduleBillsInTx(): Promise<void> }, 'generateScheduleBillsInTx').mockResolvedValue();
  vi.spyOn(service, 'getContractDetail').mockResolvedValue({} as never);
  const tenant = { companyId, isSuperManager: true, authCodes: [], dataRange: 'COMPANY', ...actor } as TenantContext;
  const run = (date = exchangeDate, newRentPrice = '3600.00', mode: 'RE_SIGN' | 'ORIGINAL_TERMS' = 'RE_SIGN') => service.exchangeContract(tenant, parent.id, {
    exchangeDate: date, version: 3, targetRoomId: '测试-勿用-新房', newRentPrice, newDepositMoney: toMoneyStr(parent.depositMoney), paymentMethodCode: 'monthly', mode,
  });
  return { run, tx, tenant, parent, generateBills };
}

describe('普通重签的后期混单', () => {
  function futureMixed({ rent = 0, received = 0, frozen = true } = {}) {
    const end = day('2026-11-30');
    const bill = oldBill([line('rent', rent, later), line('deposit', 80, null)], later);
    Object.assign(bill, { isFrozen: frozen, billPeriodEnd: end, realAmount: money(received), debtAmount: money(rent).minus(received).plus(80),
      billStatus: received ? 'PARTIAL' : 'PENDING' });
    Object.assign(bill.items[0], { periodEnd: end, realAmount: money(received) });
    if (received) bill.flowAllocations.push(receipt(bill, bill.items[0].id, received));
    const stage = { companyId: bill.companyId, generatedBillId: bill.id, startDate: later, endDate: end, stageAmount: money(rent), freeRentDays: 0 };
    return { bill, stage };
  }

  function expectNoWrites({ tx, generateBills }: ReturnType<typeof fixture>) {
    expect(tx.financeBill.updateMany).not.toHaveBeenCalled();
    expect(tx.financeBillItem.updateMany).not.toHaveBeenCalled();
    expect(tx.contractTreaty.update).not.toHaveBeenCalled();
    expect(tx.contractTreaty.create).not.toHaveBeenCalled();
    expect(tx.room.updateMany).not.toHaveBeenCalled();
    expect(tx.room.update).not.toHaveBeenCalled();
    expect(tx.contractRentStage.create).not.toHaveBeenCalled();
    expect(tx.financialAuditLog.create).not.toHaveBeenCalled();
    expect(generateBills).not.toHaveBeenCalled();
  }

  it.each([true, false])('后期零租混单冻结=%s：只转独立主押，原单不变', async frozen => {
    const { bill, stage } = futureMixed({ frozen });
    const main = settledMainDeposit(3000, true);
    const f = fixture([bill, main], [stage], { actor: storeBOperator });
    f.parent.depositMoney = money(3000);
    const before = JSON.stringify(bill);
    await f.run();
    expect(JSON.stringify(bill)).toBe(before);
    expect(main.items[0].currentRefundContractId).toBe('测试-勿用-新约');
    expect(f.tx.financeBill.updateMany).not.toHaveBeenCalled();
    expect(f.generateBills).toHaveBeenCalledOnce();
    expect(f.tx.financialAuditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      actionCode: 'CONTRACT_ROOM_EXCHANGED', beforeState: expect.objectContaining({ bills: [] }),
      afterState: expect.objectContaining({ bills: [], exchangeDeposit: expect.objectContaining({
        openedAmount: '0.00', sources: [expect.objectContaining({ billId: main.id, amount: '3000.00' })],
      }) }),
    }) });
  });

  it('同一冻结混单按原条件换房仍转复核、不落账', async () => {
    const { bill, stage } = futureMixed();
    const f = fixture([bill, settledMainDeposit(3000, true)], [stage]);
    f.parent.depositMoney = money(3000);
    const before = JSON.stringify(bill);
    await expect(f.run(exchangeDate, '3000.00', 'ORIGINAL_TERMS')).rejects.toMatchObject({ status: 409, message: expect.stringContaining('原账') });
    expect(JSON.stringify(bill)).toBe(before);
    expectNoWrites(f);
  });

  it.each([
    { rent: 0.01, received: 0, frozen: false, newRent: '0.00' },
    { rent: 100, received: 99.99, frozen: true, newRent: '3600.00' },
    { rent: 100, received: 100, frozen: true, newRent: '3600.00' },
  ])('后期房租的待收或收款冲突仍转复核：%j', async ({ newRent, ...options }) => {
    const { bill, stage } = futureMixed(options);
    const f = fixture([bill], [stage]);
    await expect(f.run(exchangeDate, newRent)).rejects.toMatchObject({ status: 409, message: expect.stringContaining('原账') });
    expectNoWrites(f);
  });

  it.each(['账头缺止日', '房租缺止日', '止日冲突', '首尾同日', '提前交叠', '互不重叠'] as const)('后期已收租混单区间：%s', async relation => {
    const { bill, stage } = futureMixed({ rent: 100, received: 100 });
    const [rent] = bill.items;
    if (relation === '账头缺止日') bill.billPeriodEnd = null;
    if (relation === '房租缺止日') rent.periodEnd = null;
    if (relation === '止日冲突') bill.billPeriodEnd = day('2026-11-20');
    const startDate = relation === '互不重叠' ? '2026-12-01' : relation === '首尾同日' ? '2026-11-30' : '2026-11-25';
    const f = fixture([bill], [stage]);
    const newStages = [{ payCount: 1, startDate, endDate: '2026-12-31', dueDate: startDate, stageAmount: '3600.00', freeRentDays: 0 }];
    const before = JSON.stringify(bill);
    const result = reconcileExchangeCycleBills(f.tx as unknown as Prisma.TransactionClient, f.tenant,
      f.parent as Parameters<typeof reconcileExchangeCycleBills>[2], exchangeDate, newStages, true);
    if (relation === '互不重叠') {
      await expect(result).resolves.toMatchObject({ changedBills: [] });
    } else {
      await expect(result).rejects.toMatchObject({ status: 409, message: expect.stringContaining('原账') });
    }
    expect(JSON.stringify(bill)).toBe(before);
    expectNoWrites(f);
  });

  it.each(['单头误标已核销', '房租行超收', '旧分期止日冲突', '没有关联分期', '缺少原流水', '有折抵'] as const)('后期混单证据不足：%s', async reason => {
    const { bill, stage } = futureMixed({ rent: 100, received: 100 });
    const [rent] = bill.items;
    if (reason === '单头误标已核销') bill.billStatus = 'SETTLED';
    if (reason === '房租行超收') rent.realAmount = money(100.01);
    if (reason === '旧分期止日冲突') stage.endDate = day('2026-11-29');
    if (reason === '缺少原流水') bill.flowAllocations = [];
    if (reason === '有折抵') rent.earnestMoney = money(0.01);
    const stages = reason === '没有关联分期' ? [] : [stage];
    const f = fixture([bill], stages);
    // 新租为零；拒绝必须来自原账证据，而非新旧租期的正额重叠。
    await expect(f.run(exchangeDate, '0.00')).rejects.toMatchObject({ status: 409, message: expect.stringContaining('原账') });
    expectNoWrites(f);
  });

  it('后期零租混单不扩大原单范围', async () => {
    const { bill, stage } = futureMixed();
    bill.storeId = '测试-勿用-其他门店';
    const f = fixture([bill], [stage], { actor: storeBOperator });
    await expect(f.run()).rejects.toMatchObject({ status: 404, message: 'Finance bill not found' });
    expectNoWrites(f);
  });

  it.each(['已转权', '历史来源', '首期补差'] as const)('后期混单和押金证据冲突：%s', async reference => {
    const { bill, stage } = futureMixed();
    const deposit = bill.items[1];
    deposit.realAmount = money(80);
    bill.items.push(line('tenant_service', 80, null));
    Object.assign(bill, { receivableAmount: money(160), realAmount: money(80), billStatus: 'PARTIAL' });
    bill.flowAllocations.push(receipt(bill, deposit.id, 80));
    const f = fixture([bill], [stage]);
    f.parent.depositMoney = money(80);
    if (reference !== '首期补差') deposit.currentRefundContractId = f.parent.id;
    if (reference !== '已转权') {
      f.parent.contractNature = 'ROOM_EXCHANGE';
      f.tx.financialAuditLog.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ afterState: { exchangeDeposit: {
        version: 1, sources: reference === '历史来源' ? [{ billId: bill.id, itemId: deposit.id, contractId: f.parent.id, amount: '79.00', receipts: [] }] : [],
        openedItemId: reference === '首期补差' ? deposit.id : null, openedAmount: '79.00', contractIds: [f.parent.id], roomIds: [],
      } } });
    }
    const before = JSON.stringify(bill);
    await expect(f.run()).rejects.toMatchObject({ status: 409, message: '押金无法承接，请转财务复核' });
    expect(JSON.stringify(bill)).toBe(before);
    expectNoWrites(f);
  });
});

describe('换房作废原账单的财务数据范围', () => {
  const periods = [
    { period: '同日', start: same, cancelledDebt: '0.00' },
    { period: '严格未来', start: later, cancelledDebt: '3000.00' },
  ];

  async function expectScopeRejection(bills: Bill[], blocked: Bill, stages: Stage[] = []) {
    const before = bills.map(balances);
    const { run, tx, generateBills } = fixture(bills, stages, { actor: storeBOperator });
    await expect(run()).rejects.toMatchObject({
      status: 404, errorCode: 'NOT_FOUND', message: expect.not.stringContaining(blocked.billCode),
    });
    expect(bills.map(balances)).toEqual(before);
    expect(tx.financeBill.updateMany).not.toHaveBeenCalled();
    expect(tx.financeBillItem.updateMany).not.toHaveBeenCalled();
    expect(tx.contractTreaty.update).not.toHaveBeenCalled();
    expect(tx.contractTreaty.create).not.toHaveBeenCalled();
    expect(tx.room.updateMany).not.toHaveBeenCalled();
    expect(tx.room.update).not.toHaveBeenCalled();
    expect(tx.contractRentStage.create).not.toHaveBeenCalled();
    expect(generateBills).not.toHaveBeenCalled();
    expect(tx.financialAuditLog.create).not.toHaveBeenCalled();
  }

  it.each(periods)('$period：B 店能办合同和目标房，不能作废 A 店的纯租原单', async ({ start }) => {
    const bill = { ...oldBill([line('rent', 3000, start)], start), storeId: storeA };
    await expectScopeRejection([bill], bill);
  });

  it.each([false, true])('同日零租混单在 A 店，80 已核销 %s：不向 B 店经办泄露原单号', async paid => {
    const { bill, stage } = zeroRentBill(paid);
    bill.storeId = storeA;
    await expectScopeRejection([bill], bill, [stage]);
  });

  it('第一张在 B 店、第二张在 A 店：整批拒办，第一张也不写', async () => {
    const first = oldBill();
    const second = { ...oldBill([line('rent', 3000, later)], later), storeId: storeA, id: '测试-勿用-账单二', billCode: '测试-勿用-第二张原单号' };
    second.items[0].id = '测试-勿用-第二张房租行';
    await expectScopeRejection([first, second], second);
  });

  it.each(periods)('$period：B 店原单在范围内，无财务改价权也能换房', async ({ start, cancelledDebt }) => {
    const bill = oldBill([line('rent', 3000, start)], start);
    const { run, tx, parent, generateBills } = fixture([bill], [], { actor: storeBOperator });
    await run();
    expect(balances(bill)).toEqual(['CANCELLED', 8, '3000.00', '0.00', cancelledDebt, [['测试-勿用-rent', '3000.00', '0.00']]]);
    expect(tx.financeBill.updateMany).toHaveBeenCalledOnce();
    expect(tx.financeBillItem.updateMany).not.toHaveBeenCalled();
    expect(tx.contractTreaty.update).toHaveBeenCalledWith({
      where: { id: parent.id, version: 3 }, data: expect.objectContaining({ contractStatus: 'SETTLED_CLOSED' }),
    });
    expect(tx.contractTreaty.create).toHaveBeenCalledWith({ data: expect.objectContaining({ storeId: storeB, roomId: '测试-勿用-新房' }) });
    expect(tx.room.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: parent.roomId }), data: expect.objectContaining({ leaseState: 'VACANT', activeContractId: null }),
    });
    expect(tx.room.update).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: '测试-勿用-新房' }), data: expect.objectContaining({ activeContractId: '测试-勿用-新约' }),
    });
    expect(tx.contractRentStage.create).toHaveBeenCalled();
    expect(generateBills).toHaveBeenCalledOnce();
    expect(tx.financialAuditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      actionCode: 'CONTRACT_ROOM_EXCHANGED',
      beforeState: expect.objectContaining({ bills: [expect.objectContaining({ id: bill.id, version: 7, billStatus: 'PENDING' })] }),
      afterState: expect.objectContaining({ bills: [expect.objectContaining({ id: bill.id, version: 8, billStatus: 'CANCELLED' })] }),
    }) });
  });
});

describe('换房按旧房租账期判定（非自然月首日）', () => {
  it('同日混单缺改价权不能因延后应收被整单取消', async () => {
    const bill = oldBill([line('rent', 3000, same), line('deposit', 80, null)]);
    const before = balances(bill);
    const { run, tenant, tx } = fixture([bill]);
    tenant.isSuperManager = false;
    await expect(run()).rejects.toMatchObject({ status: 403 });
    expect(balances(bill)).toEqual(before);
    expect(tx.contractTreaty.update).not.toHaveBeenCalled();
  });

  it.each(['RE_SIGN', 'ORIGINAL_TERMS'] as const)('%s 单头起日空、应收日 D+1：同日起租的混单只余原押金行 80', async mode => {
    const bill = oldBill([line('rent', 3000, same), line('deposit', 80, null)]);
    const main = settledMainDeposit(3000, true);
    const { run, tx, parent } = fixture([bill, main]);
    parent.depositMoney = money(3000);
    await run(exchangeDate, '3600.00', mode);
    expect(main.items[0].currentRefundContractId).toBe(mode === 'RE_SIGN' ? '测试-勿用-新约' : null);
    expect(bill.items[1].currentRefundContractId).toBeNull();
    expect(balances(bill)).toEqual(['PENDING', 8, '80.00', '0.00', '80.00', [
      ['测试-勿用-rent', '0.00', '0.00'], ['测试-勿用-deposit', '80.00', '0.00'],
    ]]);
    expect(tx.financialAuditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      actionCode: 'CONTRACT_ROOM_EXCHANGED',
      beforeState: expect.objectContaining({ bills: [expect.objectContaining({ id: bill.id, version: 7,
        billStatus: 'PENDING', receivableAmount: '3080.00', debtAmount: '3080.00', items: [
          { id: '测试-勿用-rent', amount: '3000.00', realAmount: '0.00' }, { id: '测试-勿用-deposit', amount: '80.00', realAmount: '0.00' },
        ] })] }),
      afterState: expect.objectContaining({ bills: [expect.objectContaining({ id: bill.id, version: 8,
        billStatus: 'PENDING', receivableAmount: '80.00', debtAmount: '80.00', items: [
          { id: '测试-勿用-rent', amount: '0.00', realAmount: '0.00' }, { id: '测试-勿用-deposit', amount: '80.00', realAmount: '0.00' },
        ] })] }),
    }) });
  });

  it('同日混单去租不能放过另一张旧单的待收', async () => {
    const mixed = oldBill([line('rent', 3000, same), line('deposit', 80, null)]);
    const outstanding = { ...oldBill([line('rent', 3000, earlier)], earlier), id: '测试-勿用-上期单' };
    const main = settledMainDeposit(3000, true);
    const bills = [mixed, outstanding, main];
    const before = bills.map(balances);
    const { run, parent, tx } = fixture(bills);
    parent.depositMoney = money(3000);
    await expect(run()).rejects.toMatchObject({ status: 409, message: '押金无法承接，请转财务复核' });
    expect(bills.map(balances)).toEqual(before);
    expect(main.items[0].currentRefundContractId).toBeNull();
    expect(tx.contractTreaty.update).not.toHaveBeenCalled();
  });

  it('承接约再次换房：核上游待收时，不把本次已去租的混单再算一次', async () => {
    const mixed = oldBill([line('rent', 3000, same), line('tenant_service', 80, null)]);
    const main = settledMainDeposit(3000, true);
    main.contractId = '测试-勿用-首约';
    const item = main.items[0];
    item.currentRefundContractId = mixed.contractId;
    const { run, parent, tx } = fixture([mixed, main]);
    Object.assign(parent, { contractNature: 'ROOM_EXCHANGE', depositMoney: money(3000) });
    tx.financialAuditLog.findFirst.mockResolvedValue({ afterState: { mode: 'RE_SIGN', exchangeDeposit: {
      version: 1, sources: [{ contractId: main.contractId, billId: main.id, itemId: item.id, amount: '3000.00',
        receipts: [{ id: main.flowAllocations[0].id, flowId: '测试-勿用-流水', amount: '3000.00' }] }],
      contractIds: [main.contractId, parent.id], roomIds: [parent.roomId], openedItemId: null, openedAmount: '0.00',
    } } });
    await run();
    expect(item.currentRefundContractId).toBe('测试-勿用-新约');
    expect(balances(mixed)).toEqual(['PENDING', 8, '80.00', '0.00', '80.00', [
      ['测试-勿用-rent', '0.00', '0.00'], ['测试-勿用-tenant_service', '80.00', '0.00'],
    ]]);
  });

  it('单头起日空、应收日 D+1：更早起租的旧单全部不动', async () => {
    const bill = oldBill([line('rent', 3000, earlier)]);
    const before = balances(bill);
    await fixture([bill]).run();
    expect(balances(bill)).toEqual(before);
  });

  it('单头、房租行、分期均从换房日开始，提前应收的 3000 元只作废一次', async () => {
    const bill = oldBill([line('rent', 3000, same)], same);
    bill.tradeDate = earlier;
    const { tx, run } = fixture([bill], [{ generatedBillId: bill.id, startDate: same }]);
    await run();
    expect(balances(bill)).toEqual(['CANCELLED', 8, '3000.00', '0.00', '0.00', [['测试-勿用-rent', '3000.00', '0.00']]]);
    expect(tx.financeBill.updateMany).toHaveBeenCalledOnce();
    expect(tx.financeBillItem.updateMany).not.toHaveBeenCalled();
  });

  it('单头、行起日均空可由关联分期补证；保留票面只清待收', async () => {
    const bill = oldBill([line('rent', 3000, null)]);
    await fixture([bill], [{ generatedBillId: bill.id, startDate: same }]).run();
    expect(balances(bill)).toEqual(['CANCELLED', 8, '3000.00', '0.00', '0.00', [['测试-勿用-rent', '3000.00', '0.00']]]);
  });

  it('单头较早，科目指向房租但行快照写成押金：不能漏掉该行的同日起租证据', async () => {
    const bill = oldBill([line('rent', 3000, same)], earlier);
    bill.items[0].level2Code = 'deposit';
    await expect(fixture([bill]).run()).rejects.toMatchObject({ status: 409 });
  });

  it('无起日但账期已经结束的旧租不触发同日保护', async () => {
    const bill = oldBill([line('rent', 3000, null)]);
    bill.billPeriodEnd = earlier;
    const before = balances(bill);
    await fixture([bill]).run();
    expect(balances(bill)).toEqual(before);
  });

  it('独立押金行已有同日起日，不能被次日应收误取消', async () => {
    const bill = oldBill([line('deposit', 80, same)]);
    const before = balances(bill);
    await fixture([bill]).run(exchangeDate, '3600.00', 'ORIGINAL_TERMS');
    expect(balances(bill)).toEqual(before);
  });

  it('原混单房租本来就是零且无抵扣，只剩押金：无需降价，也不增版本', async () => {
    const bill = oldBill([line('rent', 0, same), line('deposit', 80, null)]);
    const before = balances(bill);
    const { run, tenant } = fixture([bill]);
    tenant.isSuperManager = false;
    await run(exchangeDate, '3600.00', 'ORIGINAL_TERMS');
    expect(balances(bill)).toEqual(before);
  });

  it.each([false, true])('普通重签同日零租混单，80 已核销 %s：保留原单，只转主押且无需改价权', async paid => {
    const { bill, stage } = zeroRentBill(paid);
    const main = settledMainDeposit(3000, true);
    const { run, parent, tx } = fixture([bill, main], [stage], { actor: storeBOperator });
    parent.depositMoney = money(3000);
    const before = JSON.stringify(bill);
    await run();
    expect(JSON.stringify(bill)).toBe(before);
    expect(main.items[0].currentRefundContractId).toBe('测试-勿用-新约');
    expect(tx.financeBill.updateMany).not.toHaveBeenCalled();
    expect(tx.financialAuditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      actionCode: 'CONTRACT_ROOM_EXCHANGED',
      beforeState: expect.objectContaining({ bills: [] }),
      afterState: expect.objectContaining({ bills: [], exchangeDeposit: expect.objectContaining({
        openedAmount: '0.00', sources: [expect.objectContaining({ billId: main.id, amount: '3000.00' })],
      }) }),
    }) });
  });

  it.each(['原分期非零', '免租分期', '缺关联分期', '分期起日冲突', '定金全抵', '房租已收另欠杂费', '账头实收不符',
    '待收不符', '冻结', '有票', '无原收分摊', '第二笔错行', '第二笔错方向', '跨企业流水', '分摊挂错单头',
    '流水金额不符', '流水含抵扣', '流水关联冲正原流', '原收冲后再收齐', '改价后恢复'] as const)('同日混单%s：不豁免、不写账', async reason => {
    const { bill, stage, payments } = zeroRentBill(true);
    const [rent, other] = bill.items;
    const stages = [stage];
    switch (reason) {
      case '原分期非零': stage.stageAmount = money(3000); break;
      case '免租分期': stage.freeRentDays = 30; break;
      case '缺关联分期': stages.pop(); break;
      case '分期起日冲突': stage.startDate = earlier; break;
      case '定金全抵': stage.stageAmount = rent.earnestMoney = money(3000); break;
      case '房租已收另欠杂费':
        stage.stageAmount = rent.amount = rent.realAmount = bill.realAmount = money(3000);
        other.realAmount = money(0);
        bill.billStatus = 'PARTIAL';
        bill.debtAmount = money(80);
        bill.receivableAmount = money(3080);
        bill.flowAllocations = [receipt(bill, rent.id, 3000)];
        break;
      case '账头实收不符': bill.realAmount = money(79); break;
      case '待收不符': bill.debtAmount = money(1); break;
      case '冻结': bill.isFrozen = true; break;
      case '有票': bill.invoiceRecords.push({ id: '测试-勿用-有效发票' }); break;
      case '无原收分摊': bill.flowAllocations = []; break;
      case '第二笔错行': payments[1].billItemId = rent.id; break;
      case '第二笔错方向': payments[1].flow.tradeDirection = 'PAYABLE'; break;
      case '跨企业流水': payments[1].flow.companyId = '测试-勿用-其他企业'; break;
      case '分摊挂错单头': {
        const stray = receipt(bill, other.id, 5);
        stray.billId = '测试-勿用-别单';
        bill.flowAllocations.push(stray);
        break;
      }
      case '流水金额不符': payments[1].flow.tradeAmount = money(49); break;
      case '流水含抵扣': payments[1].flow.earnestApplied = money(50); break;
      case '流水关联冲正原流': payments[1].flow.reversedFromFlowId = '测试-勿用-原流'; break;
      case '原收冲后再收齐': {
        const reversed = receipt(bill, other.id, 80);
        reversed.flow.isReversed = true;
        bill.flowAllocations.push(reversed);
        break;
      }
    }
    const main = settledMainDeposit(3000, true);
    const { run, parent, tx, generateBills } = fixture([bill, main], stages);
    parent.depositMoney = money(3000);
    if (reason === '改价后恢复') tx.financialAuditLog.findFirst.mockResolvedValue({ entityId: bill.id });
    const before = JSON.stringify([bill, main]);
    await expect(run()).rejects.toMatchObject({ status: 409, message: `换房涉及原账，请财务复核账单 ${bill.billCode}` });
    expect(JSON.stringify([bill, main])).toBe(before);
    expect(tx.contractTreaty.update).not.toHaveBeenCalled();
    expect(tx.contractTreaty.create).not.toHaveBeenCalled();
    expect(tx.room.updateMany).not.toHaveBeenCalled();
    expect(tx.room.update).not.toHaveBeenCalled();
    expect(generateBills).not.toHaveBeenCalled();
    expect(tx.financialAuditLog.create).not.toHaveBeenCalled();
  });

  it.each(['日期矛盾', '起日不明', '缺明细', '科目矛盾', '应收不符', '明细已收', '部分已收', '全部已收', '有效分摊',
    '发票', '抵扣', '结转', '逾期', '坏账', '冻结', '失效'])('%s：保留账务，不结旧约', async (reason) => {
    const bill = oldBill();
    const rent = bill.items[0];
    switch (reason) {
      case '日期矛盾': bill.billPeriodStart = earlier; break;
      case '起日不明': rent.periodStart = null; break;
      case '缺明细': bill.items = []; bill.billPeriodStart = same; break;
      case '科目矛盾': rent.level2Code = 'deposit'; bill.billPeriodStart = same; break;
      case '应收不符': bill.receivableAmount = money(3100); break;
      case '明细已收': rent.realAmount = money(10); break;
      case '部分已收': bill.billStatus = 'PARTIAL'; bill.realAmount = money(900); bill.debtAmount = money(2100); break;
      case '全部已收': bill.billStatus = 'SETTLED'; bill.realAmount = money(3000); bill.debtAmount = money(0); break;
      case '有效分摊': bill.flowAllocations.push({ id: '测试-勿用-流水分摊' }); break;
      case '发票': bill.invoiceRecords.push({ id: '测试-勿用-发票' }); break;
      case '抵扣': rent.earnestMoney = money(20); break;
      case '结转': rent.arrearsCarryMoney = money(30); break;
      case '逾期': bill.isOverdue = true; break;
      case '坏账': bill.isBadDebt = true; break;
      case '冻结': bill.isFrozen = true; break;
      case '失效': bill.isInvalid = true; break;
    }
    const before = balances(bill);
    const { run, tx } = fixture([bill]);
    await expect(run()).rejects.toMatchObject({ status: 409 });
    expect(balances(bill)).toEqual(before);
    expect(tx.contractTreaty.update).not.toHaveBeenCalled();
  });

  it('同日独立押金保留，无账期的独立押金只按严格未来判断；未来普通房租退出', async () => {
    for (const [start, due, expected] of [[same, later, 'PENDING'], [null, same, 'PENDING'], [null, later, 'CANCELLED']] as const) {
      const deposit = oldBill([line('deposit', 80, null)], start);
      deposit.tradeDate = due;
      const before = balances(deposit);
      await fixture([deposit]).run(exchangeDate, '3600.00', 'ORIGINAL_TERMS');
      expect(deposit.billStatus).toBe(expected);
      if (expected === 'PENDING') expect(balances(deposit)).toEqual(before);
    }
    const future = oldBill([line('rent', 3000, later)], later);
    await fixture([future]).run();
    expect([future.billStatus, future.version]).toEqual(['CANCELLED', 8]);
  });

  it('本期未出旧单不补造；仅后期已收、且今天是未出账分期首日也拒办', async () => {
    const stage = { generatedBillId: null, startDate: same };
    const empty = fixture([], [stage]);
    await empty.run();
    expect(empty.tx.contractTreaty.create).toHaveBeenCalledOnce();
    expect(empty.tx.financeBill.updateMany).not.toHaveBeenCalled();
    const prepaid = oldBill([line('rent', 3000, later)], later);
    prepaid.billStatus = 'SETTLED';
    prepaid.realAmount = money(3000);
    prepaid.debtAmount = money(0);
    await expect(fixture([prepaid], [stage]).run()).rejects.toMatchObject({ status: 409 });
  });

  it.each([
    ['2026-11-16', '抵券'], ['2026-11-30', '抵券'],
    ['2026-11-16', '冻结'], ['2026-11-30', '冻结'],
    ['2026-11-16', '有效发票'], ['2026-11-30', '有效发票'],
    ['2026-11-16', '部分已收'], ['2026-11-30', '部分已收'],
    ['2026-11-16', '逾期待收'], ['2026-11-30', '逾期待收'],
  ])('%s 换房，12 月旧租%s仍有待收：409 财务复核，不出新租', async (date, reason) => {
    const start = day('2026-12-01');
    const bill = oldBill([line('rent', 3000, start)], start);
    bill.billPeriodEnd = day('2026-12-31');
    const rent = bill.items[0];
    switch (reason) {
      case '抵券':
        rent.couponMoney = money(20);
        rent.amount = bill.receivableAmount = bill.debtAmount = money(2980);
        break;
      case '冻结': bill.isFrozen = true; break;
      case '有效发票': bill.invoiceRecords.push({ id: '测试-勿用-12月发票' }); break;
      case '部分已收':
        bill.billStatus = 'PARTIAL';
        rent.realAmount = bill.realAmount = money(900);
        bill.debtAmount = money(2100);
        bill.flowAllocations.push({ id: '测试-勿用-12月分摊' });
        break;
      case '逾期待收': bill.billStatus = 'OVERDUE'; break;
    }
    const { run, tx, parent } = fixture([bill], [{ generatedBillId: bill.id, startDate: start }]);
    parent.contractStart = day('2026-11-01');
    await expect(run(date)).rejects.toMatchObject({
      status: 409, errorCode: 'CONFLICT', message: expect.stringContaining(`请财务复核账单 ${bill.billCode}`),
    });
    expect(tx.financeBill.updateMany).not.toHaveBeenCalled();
    expect(tx.financeBillItem.updateMany).not.toHaveBeenCalled();
    expect(tx.contractTreaty.update).not.toHaveBeenCalled();
    expect(tx.contractTreaty.create).not.toHaveBeenCalled();
    expect(tx.room.updateMany).not.toHaveBeenCalled();
    expect(tx.room.update).not.toHaveBeenCalled();
  });

  it('新租金为零也不能遗留严格未来的有票旧待收', async () => {
    const current = oldBill();
    const future = { ...oldBill([line('rent', 3000, later)], later), id: '测试-勿用-后期单', billCode: '测试-勿用-后期单号' };
    future.invoiceRecords.push({ id: '测试-勿用-后期发票' });
    const { run, tx } = fixture([current, future]);
    await expect(run(exchangeDate, '0.00')).rejects.toMatchObject({
      status: 409, errorCode: 'CONFLICT', message: expect.stringContaining(`请财务复核账单 ${future.billCode}`),
    });
    expect(tx.financeBill.updateMany).not.toHaveBeenCalled();
    expect(tx.financeBillItem.updateMany).not.toHaveBeenCalled();
    expect(tx.contractTreaty.update).not.toHaveBeenCalled();
    expect(tx.contractTreaty.create).not.toHaveBeenCalled();
  });

  it.each([
    ['2026-11-01', 'CANCELLED', '0.00', '3000.00', ['3600.00', '3600.00']],
    ['2026-11-16', 'PENDING', '3000.00', '3000.00', ['3600.00', '1920.00']],
    ['2026-11-30', 'PENDING', '3000.00', '3000.00', ['3600.00', '240.00']],
    ['2026-12-01', 'PENDING', '3000.00', '0.00', ['3600.00']],
  ] as const)('%s 普通未收旧租按账期退出，新约分期金额不变', async (date, novemberStatus, novemberDebt, decemberDebt, amounts) => {
    const november = oldBill([line('rent', 3000, day('2026-11-01'))]);
    const december = { ...oldBill([line('rent', 3000, day('2026-12-01'))]), id: '测试-勿用-十二月单' };
    const { run, tx } = fixture([november, december]);
    await run(date);
    expect([november.billStatus, toMoneyStr(november.debtAmount)]).toEqual([novemberStatus, novemberDebt]);
    expect([december.billStatus, toMoneyStr(december.debtAmount)]).toEqual(['CANCELLED', decemberDebt]);
    expect(tx.contractRentStage.create.mock.calls.map(([stage]) => stage.data.stageAmount)).toEqual(amounts);
  });

  it('缺历史分期的旧约，合同首日换房也不能重复收取后期已付房租', async () => {
    const prepaid = oldBill([line('rent', 3000, later)], later);
    prepaid.billStatus = 'SETTLED';
    prepaid.realAmount = money(3000);
    prepaid.debtAmount = money(0);
    const { run, parent } = fixture([prepaid]);
    parent.contractStart = same;
    await expect(run()).rejects.toMatchObject({ status: 409 });
  });

  it.each([true, false])('更早已收旧租与同日已收独立押金：具备原行收款分摊 %s', async (hasReceipt) => {
    const rent = oldBill([line('rent', 3000, earlier)], earlier);
    rent.billStatus = 'SETTLED';
    rent.items[0].realAmount = rent.realAmount = rent.receivableAmount;
    rent.debtAmount = money(0);
    const deposit = settledMainDeposit(80, hasReceipt);
    const item = deposit.items[0];
    const before = [balances(rent), balances(deposit)];
    const f = fixture([rent, deposit], [{ generatedBillId: null, startDate: same }]);
    f.parent.depositMoney = money(80);
    if (hasReceipt) {
      await f.run();
      expect(item.currentRefundContractId).toBe('测试-勿用-新约');
    }
    else {
      await expect(f.run()).rejects.toMatchObject({ status: 409, message: '押金无法承接，请转财务复核' });
      expect(f.tx.contractTreaty.update).not.toHaveBeenCalled();
    }
    expect([balances(rent), balances(deposit)]).toEqual(before);
  });

  it.each(['noUpdateMoney', 'forbidModifyReceivable'])('混单遵守企业禁改价策略 %s', async (key) => {
    const bill = oldBill([line('rent', 3000, same), line('deposit', 80, null)]);
    const { tx, run } = fixture([bill]);
    tx.businessRuleConfig.findMany.mockResolvedValue([{ rulePayload: { [key]: true } }]);
    const before = balances(bill);
    await expect(run()).rejects.toMatchObject({ status: 409, message: expect.stringContaining(bill.billCode) });
    expect(balances(bill)).toEqual(before);
    expect(tx.contractTreaty.update).not.toHaveBeenCalled();
  });

  it('第二张单版本冲突：第一张回滚、合同与两房未更新', async () => {
    const first = oldBill();
    const second = { ...oldBill([line('rent', 3000, later)], later), id: '测试-勿用-账单二' };
    const before = [balances(first), balances(second)];
    const { run, tx } = fixture([first, second], [], { staleId: second.id });
    await expect(run()).rejects.toMatchObject({ status: 409, errorCode: 'VERSION_CONFLICT' });
    expect([balances(first), balances(second)]).toEqual(before);
    expect(tx.contractTreaty.update).not.toHaveBeenCalled();
    expect(tx.room.updateMany).not.toHaveBeenCalled();
    expect(tx.room.update).not.toHaveBeenCalled();
  });
});

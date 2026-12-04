import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import path from 'node:path';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AUTH_CODES, buildDefaultPositionCorePermissions } from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { encryptPii, hashPassword, hmacBlindIndex, maskPhone, REDACTED_MONEY } from '@mengine/domain-rules';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import { AppModule } from '../src/app.module';
import { buildFinanceBillScopeWhere } from '../src/common/data-scope.helper';
import { buildQftExcelBuffer } from '../src/common/excel.util';
import type { TenantContext } from '../src/common/tenant.context';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { loadFinanceRedactionActor } from '../src/modules/finance/finance-bill-redaction';
import { FinanceExcelService } from '../src/modules/finance/finance-excel.service';
import { FinanceService } from '../src/modules/finance/finance.service';
import { applyEarnestRefundAccountingInTx } from '../src/modules/property/earnest-deposit.helper';

const companyId: string = DEMO_IDS.companyAlpha;
const storeId: string = DEMO_IDS.storePudong;
const prefix = `测试-勿用-${randomUUID().replaceAll('-', '').slice(0, 16)}-`;
const voucher = { companyId, entityType: 'FinanceFlowRecord', actionCode: 'LANDLORD_STAGE_SETTLED' };
const bills = '/api/v1/finance/bills';
const flows = '/api/v1/finance/flows';
const transactionAt = '2032-01-01T12:00:00.000Z';
const reason = `${prefix}逐笔冲回`;

// 也能在没有 PG 的工作树上运行。走公开批付入口，观察付款事务实际写入的凭据。
describe('无库核销回归', () => {
  it.each(['第1期', '押金', '差一分'])('%s：只为账实相符的原分期记余款 80.00', async kind => {
    const id = randomUUID();
    const flowId = randomUUID();
    const bill = {
      id, companyId, storeId, items: [], sourceType: 'CONTRACT_CYCLE', tradeDirection: 'PAYABLE',
      counterpartyType: 'LANDLORD', contractId: randomUUID(), contract: { rentType: 'LANDLORD_PAYABLE' },
      billTerm: kind === '押金' ? kind : '第1期', billStatus: 'PARTIAL', version: 2,
      receivableAmount: new Prisma.Decimal(100), realAmount: new Prisma.Decimal(20),
      debtAmount: new Prisma.Decimal(kind === '差一分' ? '79.99' : '80.00'),
    };
    const tx = {
      $executeRaw: vi.fn(), contractRentStage: { findFirst: async () => ({ payCount: 1 }) },
      financialAuditLog: { create: vi.fn() }, financeBill: { findMany: async () => [bill], updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      financeFlowRecord: { findFirst: async () => null, create: async () => ({ id: flowId }) },
    };
    const service = new FinanceService({ withTenant: (_: string, work: (t: typeof tx) => unknown) => work(tx) } as unknown as TenantPrismaService);
    const result = service.batchSettleBills({ companyId, isSuperManager: true } as TenantContext, randomUUID(),
      { billIds: [id], transactionAt, paymentMethodCode: 'cash' });
    if (kind !== '第1期') {
      await expect(result).rejects.toMatchObject({ errorCode: 'STATE_TRANSITION_INVALID' });
      expect(tx.financeBill.updateMany).not.toHaveBeenCalled();
      expect(tx.financialAuditLog.create).not.toHaveBeenCalled();
      return;
    }
    expect(await result).toEqual({ generatedFlowIds: [flowId], settledCount: 1 });
    expect(tx.financialAuditLog.create).toHaveBeenCalledTimes(1);
    expect(tx.financialAuditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      ...voucher, entityId: flowId, deltaAmount: '80.00', afterState: { billId: id, tradeDirection: 'PAYABLE' },
    }) });
  });
  it('两笔有效付款的账头只扣后笔 80，重放同一冲正', async () => {
    const id = randomUUID(), key = randomUUID();
    const money = (v: number) => new Prisma.Decimal(v);
    const bill = { id, companyId, storeId, contractId: randomUUID(), sourceType: 'CONTRACT_CYCLE', billTerm: '第1期',
      counterpartyType: 'LANDLORD', tradeDirection: 'PAYABLE', contract: { rentType: 'LANDLORD_PAYABLE' },
      items: [], receivableAmount: money(100), realAmount: money(100), debtAmount: money(0), billStatus: 'SETTLED', version: 3 };
    const originals = [20, 80].map(n => ({ id: randomUUID(), companyId, storeId, version: 1, natureCode: 'NORMAL',
      isReversed: false, reversedFromFlowId: null, tradeDirection: 'PAYABLE', tradeAmount: money(n), companyServiceFee: money(0),
      tenantServiceFee: money(0), payeeServiceFee: money(0), transactionAt: new Date(), remarkTenantName: null,
      serialNumber: `${prefix}${n}`, allocations: [], _count: { allocations: 0 } }));
    const last = originals[1];
    const logs = originals.map(f => ({ entityId: f.id, afterState: { billId: id, tradeDirection: 'PAYABLE' }, deltaAmount: f.tradeAmount }));
    let reversal: object | null = null;
    const tx = {
      $executeRaw: vi.fn(), contractRentStage: { findFirst: async () => ({ payCount: 1 }) },
      financialAuditLog: { findMany: async ({ where }: { where: { entityId?: { in: string[] } | string } }) =>
        logs.filter(l => !where.entityId || (typeof where.entityId === 'string' ? where.entityId === l.entityId : where.entityId.in.includes(l.entityId))),
      create: vi.fn() },
      financeFlowRecord: {
        findFirst: async ({ where }: { where: { idempotencyKey?: string } }) => where.idempotencyKey ? reversal : last,
        findMany: async () => originals, update: vi.fn(),
        create: vi.fn(async () => (reversal = { ...last, id: randomUUID(), natureCode: 'REVERSAL', reversedFromFlowId: last.id })),
      },
      financeBill: { findFirst: async () => bill, findMany: async () => [bill], update: vi.fn(), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      companyMember: { findFirst: async () => null }, auditTodoAlert: { create: vi.fn() }, domainOutboxEvent: { create: vi.fn() },
    };
    const service = new FinanceService({ withTenant: (_: string, work: (t: typeof tx) => unknown) => work(tx) } as unknown as TenantPrismaService);
    const reverse = () => service.reverseFlow({ companyId, isSuperManager: true } as TenantContext, last.id, key, { version: 1, reverseReason: reason });
    const result = await reverse();
    expect(result.reversedFromFlowId).toBe(last.id);
    expect((await reverse()).id).toBe(result.id);
    expect(tx.financeFlowRecord.create).toHaveBeenCalledTimes(1);
    expect([...tx.financeBill.update.mock.calls, ...tx.financeBill.updateMany.mock.calls]).toEqual([[expect.objectContaining({
      where: expect.objectContaining({ id }), data: expect.objectContaining({ realAmount: '20.00', debtAmount: '80.00', billStatus: 'PARTIAL' }),
    })]]);
  });
  it.each(['单付', '批付'])('%s：待付少一分，即使导致超限或零余款也报账证冲突', async kind => {
    const id = randomUUID();
    const bill = { id, companyId, storeId, tradeDirection: 'PAYABLE', sourceType: 'CONTRACT_CYCLE', counterpartyType: 'LANDLORD',
      items: [], billTerm: '第1期', contract: { rentType: 'LANDLORD_PAYABLE' }, contractId: randomUUID(), version: 1, billStatus: 'PARTIAL',
      receivableAmount: new Prisma.Decimal(100), realAmount: new Prisma.Decimal('99.99'), debtAmount: new Prisma.Decimal(0) };
    const tx = {
      $executeRaw: vi.fn(), financeBill: { findFirst: async () => bill, findMany: async () => [bill], updateMany: vi.fn() },
      businessRuleConfig: { findMany: async () => [] }, financeFlowRecord: { findFirst: async () => null, create: vi.fn() },
    };
    const service = new FinanceService({ withTenant: (_: string, work: (t: typeof tx) => unknown) => work(tx) } as unknown as TenantPrismaService);
    const tenant = { companyId, isSuperManager: true } as TenantContext;
    const input = { transactionAt, paymentMethodCode: 'cash' };
    const result = kind === '单付'
      ? service.settleBill(tenant, id, randomUUID(), { ...input, version: 1, tradeAmount: '0.01', evidencePictureUrls: [] })
      : service.batchSettleBills(tenant, randomUUID(), { ...input, billIds: [id] });
    await expect(result).rejects.toMatchObject({ errorCode: 'STATE_TRANSITION_INVALID' });
    expect(tx.financeFlowRecord.create).not.toHaveBeenCalled();
    expect(tx.financeBill.updateMany).not.toHaveBeenCalled();
  });
});

function detailFixture() {
  const money = (n: number) => new Prisma.Decimal(n);
  const billId: string = randomUUID();
  const bill = {
    id: billId, companyId, storeId, billCode: `${prefix}首期`, tradeDate: new Date(transactionAt),
    sourceType: 'CONTRACT_CYCLE', tradeDirection: 'PAYABLE', counterpartyType: 'LANDLORD',
    counterpartyName: `${prefix}房东`, billTerm: '第1期', billStatus: 'PARTIAL', items: [], flowAllocations: [],
    deletedAt: null as Date | null, isInvalid: false,
    collectionRecords: [], receivableAmount: money(100), realAmount: money(20), debtAmount: money(80),
    lateFeeAmount: money(0), serviceFeeAmount: money(0),
  };
  function payment(amount: number) {
    return {
      id: randomUUID(), companyId, storeId, serialNumber: `${prefix}原流-${amount}`, transactionAt: new Date(transactionAt),
      paymentMethodCode: 'cash', finalAuditStatus: 'PENDING', isReversed: false, natureCode: 'NORMAL',
      reversedFromFlowId: null as string | null, tradeDirection: 'PAYABLE', tradeAmount: money(amount), companyServiceFee: money(0),
      tenantServiceFee: money(0), payeeServiceFee: money(0), lateAmount: money(0), version: 3, allocations: [],
      store: { storeName: `${prefix}门店` }, cashierStatus: 'PENDING', entrustPayoutOrders: [],
      _count: { allocations: 0 }, remark: `测试-勿用-已付${amount.toFixed(2)}元`, remarkTenantName: null, remarkTemplate: null,
    };
  }
  function receipt(flow: ReturnType<typeof payment>) {
    return { ...voucher, entityId: flow.id, deltaAmount: flow.tradeAmount, afterState: { billId: bill.id, tradeDirection: 'PAYABLE' } };
  }
  const first = payment(20);
  const originals = [first];
  const logs = [receipt(first)];
  // 分开模拟备注查原单和按范围查单号：不能无条件返回已经作废或软删除的单。
  function matchesBill(where: Prisma.FinanceBillWhereInput = {}): boolean {
    const conditions = where.AND ?? [];
    return (Array.isArray(conditions) ? conditions : [conditions]).every(matchesBill) &&
      (!where.companyId || where.companyId === bill.companyId) &&
      (where.deletedAt !== null || bill.deletedAt === null) &&
      (typeof where.billStatus !== 'object' || where.billStatus.not !== bill.billStatus) &&
      (where.isInvalid !== false || !bill.isInvalid) &&
      (!where.items?.none || bill.items.length === 0);
  }
  type ReceiptFilter = { companyId: string; entityType: string; actionCode: string;
    OR?: { afterState: { equals: string } }[]; entityId?: { in: string[] } };
  const tx = {
    $queryRaw: async () => originals.map(f => ({ id: f.id, at: f.transactionAt.toISOString() })),
    businessRuleConfig: { findFirst: async () => null },
    positionRole: { findFirst: async () => ({ corePermissions: buildDefaultPositionCorePermissions(true) }) },
    financeBill: {
      findFirst: vi.fn(async (): Promise<typeof bill | null> => bill),
      findMany: vi.fn(async ({ where }: Prisma.FinanceBillFindManyArgs) => matchesBill(where) ? [bill] : []),
    },
    financialAuditLog: {
      create: vi.fn(),
      findFirst: async () => null,
      findMany: vi.fn(async ({ where }: { where: ReceiptFilter }) => logs.filter(l =>
        l.companyId === where.companyId && l.entityType === where.entityType && l.actionCode === where.actionCode &&
        (!where.OR || where.OR.some(cond => cond.afterState.equals === l.afterState.billId)) &&
        (!where.entityId || where.entityId.in.includes(l.entityId)))),
    },
    financeFlowRecord: {
      findMany: async ({ where }: Prisma.FinanceFlowRecordFindManyArgs) => {
        const byId = typeof where?.id === 'object' ? where.id.in : undefined;
        if (Array.isArray(byId)) return originals.filter(f => byId.includes(f.id) && f.companyId === where?.companyId);
        // 此夹具唯一的 SELF 场景：命中的是出纳本人，原单另行查权。
        if (tenant.dataRange === 'SELF' && where?.OR) {
          return originals.filter(f => 'cashierMemberId' in f && f.cashierMemberId === tenant.memberId);
        }
        return originals;
      },
      count: async () => originals.length,
      findFirst: async ({ where }: { where: { AND: [unknown, { serialNumber: string }] } }) =>
        originals.find(f => f.serialNumber === where.AND[1].serialNumber),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; version: number };
        data: { remark: string; version: { increment: number } } }) => {
        const flow = originals.find(f => f.id === where.id && f.version === where.version);
        if (!flow) return { count: 0 };
        flow.remark = data.remark;
        flow.version += data.version.increment;
        return { count: 1 };
      }),
    },
  };
  const prisma = { withTenant: (company: string, read: (t: typeof tx) => unknown) => {
    expect(company).toBe(companyId);
    return read(tx);
  } } as unknown as TenantPrismaService;
  const service = new FinanceService(prisma);
  const excel = new FinanceExcelService(prisma, service);
  const tenant = { companyId, storeId, memberId: randomUUID(), positionId: randomUUID(), isSuperManager: true } as TenantContext;
  return { bill, first, originals, payment, logs, receipt, tx, tenant, service, excel, read: () => service.getBillDetail(tenant, bill.id) };
}

describe('无库账单详情的房东分期付款', () => {
  it('从 20 到 100，逐笔冲回时仅剩未冲原流', async () => {
    const { bill, first, originals, payment, receipt, logs, read } = detailFixture();
    const expected = (flow: typeof first) => ({
      id: flow.id, billItemId: null, serialNumber: flow.serialNumber, transactionAt: flow.transactionAt.toISOString(), paymentMethodCode: 'cash',
      allocatedAmount: flow.tradeAmount.negated().toFixed(2), tradeDirection: 'PAYABLE', remark: flow.remark,
      isReversed: false, finalAuditStatus: flow.finalAuditStatus,
    });
    expect(await read()).toMatchObject({ receivableAmount: '100.00', realAmount: '20.00', debtAmount: '80.00',
      receivedWithoutFlow: false, items: [], flows: [expected(first)] });
    const last = payment(80);
    last.transactionAt = new Date('2032-01-02T12:00:00Z');
    originals.push(last);
    logs.push(receipt(last));
    bill.realAmount = bill.receivableAmount;
    bill.debtAmount = new Prisma.Decimal(0);
    bill.billStatus = 'SETTLED';
    const paid = await read();
    expect(paid).toMatchObject({ realAmount: '100.00', debtAmount: '0.00', receivedWithoutFlow: false });
    expect(paid.flows).toHaveLength(2);
    expect(paid.flows).toEqual(expect.arrayContaining([expected(first), expected(last)]));
    last.isReversed = true;
    bill.billStatus = 'PARTIAL';
    bill.realAmount = first.tradeAmount;
    bill.debtAmount = last.tradeAmount;
    const reversal = { ...last, id: randomUUID(), isReversed: false, natureCode: 'REVERSAL', reversedFromFlowId: last.id };
    originals.push(reversal);
    logs.push(receipt(reversal));
    expect((await read()).flows).toEqual([expected(first)]);
    first.isReversed = true;
    bill.realAmount = new Prisma.Decimal(0);
    bill.debtAmount = bill.receivableAmount;
    bill.billStatus = 'PENDING';
    expect(await read()).toMatchObject({ debtAmount: '100.00', receivedWithoutFlow: false, flows: [] });
  });

  it.each([
    ['坏账单ID', ({ logs }) => { logs[0].afterState.billId = `${prefix}坏ID`; }],
    ['错方向', ({ logs }) => { logs[0].afterState.tradeDirection = 'RECEIVABLE'; }],
    ['零额', ({ logs }) => { logs[0].deltaAmount = new Prisma.Decimal(0); }],
    ['负额', ({ logs }) => { logs[0].deltaAmount = logs[0].deltaAmount.negated(); }],
    ['毛额不等', ({ first }) => { first.companyServiceFee = new Prisma.Decimal(80); }],
    ['重复凭据', ({ logs }) => { logs.push({ ...logs[0] }); }],
    ['同流指向另一单', ({ logs }) => {
      logs.push({ ...logs[0], afterState: { ...logs[0].afterState, billId: randomUUID() } });
    }],
    ['原流缺失', ({ originals }) => { originals.pop(); }],
    ['原流跨店', ({ first }) => { first.storeId = DEMO_IDS.storeXuhui; }],
    ['跨企业凭据', ({ logs }) => { logs[0].companyId = DEMO_IDS.companyBeta; }],
    ['跨企业流水', ({ first }) => { first.companyId = DEMO_IDS.companyBeta; }],
    ['原流有分摊', ({ first }) => { first._count.allocations = 1; }],
  ] satisfies [string, (fixture: ReturnType<typeof detailFixture>) => void][])('%s：不补入汇总', async (_kind, invalidate) => {
    const fixture = detailFixture();
    invalidate(fixture);
    expect(await fixture.read()).toMatchObject({ receivedWithoutFlow: true, flows: [] });
  });

  it('同店他人的范围外单仍为 404，不读取付款凭据', async () => {
    const { bill, tx, tenant, read } = detailFixture();
    Object.assign(tenant, { isSuperManager: false, dataRange: 'SELF' });
    tx.financeBill.findFirst.mockResolvedValue(null);
    await expect(read()).rejects.toMatchObject({ status: 404 });
    expect(tx.financeBill.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { AND: [buildFinanceBillScopeWhere(tenant), { id: bill.id }] },
    }));
    expect(tx.financialAuditLog.findMany).not.toHaveBeenCalled();
  });

  it('老单同一原流的两行分摊保留原字段和符号，混入账头凭据也不重复', async () => {
    const { bill, first, logs, receipt, read } = detailFixture();
    first.tradeAmount = bill.receivableAmount;
    first._count.allocations = 2;
    const items = [20, 80].map(amount => ({
      id: randomUUID(), itemTradeDate: bill.tradeDate, amount: new Prisma.Decimal(amount), tradeDirection: 'PAYABLE',
      realAmount: new Prisma.Decimal(amount), couponMoney: 0, earnestMoney: 0, discountMoney: 0, rentFreeMoney: 0, lateMoney: 0,
    }));
    const flow = { ...first, allocations: items.map(() => ({ bill })) };
    Object.assign(bill, {
      items, realAmount: bill.receivableAmount, debtAmount: new Prisma.Decimal(0), billStatus: 'SETTLED',
      flowAllocations: items.map(item => ({ flow, billItem: item, billItemId: item.id, allocatedAmount: item.amount })),
    });
    const rows = items.map(item => ({
      id: first.id, serialNumber: first.serialNumber, transactionAt, paymentMethodCode: 'cash', tradeDirection: 'PAYABLE',
      remark: first.remark, finalAuditStatus: first.finalAuditStatus, isReversed: false,
      billItemId: item.id, allocatedAmount: item.amount.toFixed(2),
    }));
    logs.length = 0;
    expect((await read()).flows).toEqual(rows);
    logs.push(receipt(first));
    expect((await read()).flows).toEqual(rows);
  });

  it('可见流水金额、不可见首期原单金额：账头、付款金额及备注数字均遮蔽', async () => {
    const { first, tenant, service, tx, read } = detailFixture();
    Object.assign(tenant, { isSuperManager: false, dataRange: 'STORE',
      fieldMaskingConfig: { viewHouseJoePrice: true, viewHouseDepositMoney: false } });
    const actor = await loadFinanceRedactionActor(tx as unknown as Prisma.TransactionClient, tenant);
    expect(service.resolveFinanceFlowAmountVisible(actor, first)).toBe(true);
    const detail = await read();
    expect(detail).not.toHaveProperty('receivedWithoutFlow');
    expect(detail).toMatchObject({ receivableAmount: REDACTED_MONEY, realAmount: REDACTED_MONEY, debtAmount: REDACTED_MONEY,
      flows: [{ id: first.id, allocatedAmount: REDACTED_MONEY, tradeDirection: 'PAYABLE',
        remark: `测试-勿用-已付${REDACTED_MONEY}元` }] });
  });
});

describe('无库房东分期原流备注读出与导回', () => {
  const original = '测试-勿用-已付20.00元';
  const masked = `测试-勿用-已付${REDACTED_MONEY}元`;

  function setup(viewHouseDepositMoney = false) {
    const fixture = detailFixture();
    const { excel, tenant } = fixture;
    Object.assign(tenant, { isSuperManager: false, dataRange: 'STORE',
      fieldMaskingConfig: { viewHouseJoePrice: true, viewHouseDepositMoney } });
    const importCell = (serial: string, cell: string) => excel.importFlowRemarksFromExcel(tenant, {
      fileName: `${prefix}备注.xlsx`,
      dataBase64: buildQftExcelBuffer(['财务流水号', '备注'], [[serial, cell]]).toString('base64'),
    });
    return { ...fixture, importCell };
  }

  function reverseOnlyPayment({ first, bill }: ReturnType<typeof setup>) {
    first.isReversed = true;
    first.version += 1;
    bill.realAmount = new Prisma.Decimal(0);
    bill.debtAmount = bill.receivableAmount;
    bill.billStatus = 'PENDING';
  }

  it('受限员工复制详情遮蔽备注原样导回，零更新且原文和版本不变', async () => {
    const { first, read, importCell, tx } = setup();
    const { flows } = await read();
    expect(flows).toMatchObject([{ id: first.id, serialNumber: first.serialNumber, allocatedAmount: REDACTED_MONEY,
      tradeDirection: 'PAYABLE', remark: masked }]);
    const result = await importCell(flows[0].serialNumber, flows[0].remark!);
    expect([result.updatedCount, first.remark, first.version]).toEqual([0, original, 3]);
    expect(result).toEqual({ totalRows: 1, updatedCount: 0, notFoundSerials: [], errors: [] });
    expect(tx.financeFlowRecord.updateMany).not.toHaveBeenCalled();
    expect(tx.financialAuditLog.create).not.toHaveBeenCalled();
  });

  it('受限员工修改仍含占位的备注报冲突，改成无占位的新备注只更新一次', async () => {
    const { first, importCell } = setup();
    const result = await importCell(first.serialNumber, `${masked}，已核对`);
    expect(result).toMatchObject({ updatedCount: 0, errors: [{ rowNo: 2, message: '备注含脱敏金额，请由可查看该方向金额的员工修改' }] });
    expect([first.remark, first.version]).toEqual([original, 3]);
    const edited = '测试-勿用-已核对';
    expect(await importCell(first.serialNumber, edited)).toMatchObject({ updatedCount: 1, errors: [] });
    expect([first.remark, first.version]).toEqual([edited, 4]);
  });

  it('可见员工在详情读到原文，修改后导回更新一笔且版本加一', async () => {
    const { first, read, importCell } = setup(true);
    const detail = await read();
    expect(detail).toMatchObject({ receivableAmount: '100.00', realAmount: '20.00', debtAmount: '80.00',
      receivedWithoutFlow: false, flows: [{ allocatedAmount: '-20.00', remark: original }] });
    const edited = `${detail.flows[0].remark}，已核对`;
    expect(await importCell(detail.flows[0].serialNumber, edited)).toEqual({
      totalRows: 1, updatedCount: 1, notFoundSerials: [], errors: [],
    });
    expect([first.remark, first.version]).toEqual([edited, 4]);
  });

  describe.each([
    ['流水账', {}], ['未出纳', { natureCode: 'NORMAL', cashierStatus: 'PENDING' }],
  ] as const)('%s', (_tab, filters) => {
    it.each([false, true])('列表与详情的备注一致，流水金额仍可见（可见原单=%s）', async visible => {
      const { service, tenant, bill, first, read } = setup(visible);
      const { items, total } = await service.listFlows(tenant, filters);
      expect(total).toBe(1);
      expect(items).toMatchObject([{ id: first.id, tradeAmount: '20.00', itemDetails: [], remark: visible ? original : masked,
        linkedBills: [{ billId: bill.id, billCode: bill.billCode }] }]);
      expect(items[0].remark).toBe((await read()).flows[0].remark);
    });
    it.each(['summary', 'items'])('%s 导出的备注按原单权限遮蔽，实付金额不变', async viewMode => {
      for (const visible of [false, true]) {
        const { excel, tenant, first } = setup(visible);
        const { buffer } = await excel.exportFlowsExcel(tenant, { ...filters, viewMode });
        const sheet = XLSX.read(buffer, { type: 'buffer' }).Sheets['第1页'];
        expect(XLSX.utils.sheet_to_json(sheet)).toMatchObject([{
          财务流水号: first.serialNumber, 备注: visible ? original : masked, 实付金额: 20,
        }]);
      }
    });
  });

  it('已命中的流水仍按原单遮蔽，不返回范围外的关联单号', async () => {
    const { bill, first, service, tenant, tx } = setup();
    tenant.dataRange = 'SELF';
    Object.assign(first, { cashierMemberId: tenant.memberId });
    tx.financeBill.findMany.mockImplementation(async ({ where }) => where?.AND ? [] : [bill]);
    const { items } = await service.listFlows(tenant, {});
    expect(items).toMatchObject([{ id: first.id, remark: masked, tradeAmount: '20.00', linkedBills: [] }]);
    expect(tx.financeBill.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { AND: [buildFinanceBillScopeWhere(tenant), expect.objectContaining({ id: { in: [bill.id] } })] },
    }));
  });

  describe.each(['红冲', '红冲后作废', '红冲后软删除'])('%s', state => {
    function changeState(fixture: ReturnType<typeof setup>) {
      reverseOnlyPayment(fixture);
      if (state === '红冲后作废') fixture.bill.billStatus = 'CANCELLED';
      if (state === '红冲后软删除') fixture.bill.deletedAt = new Date(transactionAt);
    }

    it.each(['summary', 'items'])('%s 旧表原样导回零更新，原文和红冲后版本不变', async viewMode => {
      const fixture = setup();
      const { first, excel, tenant, tx } = fixture;
      const { buffer, filename } = await excel.exportFlowsExcel(tenant, { viewMode });
      const sheet = XLSX.read(buffer, { type: 'buffer' }).Sheets['第1页'];
      expect(XLSX.utils.sheet_to_json(sheet)).toMatchObject([{ 财务流水号: first.serialNumber, 备注: masked }]);
      changeState(fixture);
      const result = await excel.importFlowRemarksFromExcel(tenant, { fileName: filename, dataBase64: buffer.toString('base64') });
      expect([result.updatedCount, first.remark, first.version]).toEqual([0, original, 4]);
      expect(result).toEqual({ totalRows: 1, updatedCount: 0, notFoundSerials: [], errors: [] });
      expect(tx.financeFlowRecord.updateMany).not.toHaveBeenCalled();
      expect(tx.financialAuditLog.create).not.toHaveBeenCalled();
    });

    it.each([false, true])('已冲原流列表和两种新导出按原单遮蔽，单号仍按范围返回（可见原单=%s）', async visible => {
      const fixture = setup(visible);
      const { service, excel, tenant, first, bill } = fixture;
      changeState(fixture);
      const remark = visible ? original : masked;
      const linkedBills = state === '红冲' ? [{ billId: bill.id, billCode: bill.billCode }] : [];
      expect((await service.listFlows(tenant, {})).items).toMatchObject([{
        id: first.id, isReversed: true, remark, tradeAmount: '20.00', linkedBills,
      }]);
      for (const viewMode of ['summary', 'items']) {
        const { buffer } = await excel.exportFlowsExcel(tenant, { viewMode });
        const sheet = XLSX.read(buffer, { type: 'buffer' }).Sheets['第1页'];
        expect(XLSX.utils.sheet_to_json(sheet)).toMatchObject([{ 财务流水号: first.serialNumber, 备注: remark, 实付金额: 20 }]);
      }
    });
  });

  it.each([false, true])('只冲后笔 80：两条原流备注均按原单判定，详情仅余 20（可见原单=%s）', async visible => {
    const { service, tenant, first, originals, payment, logs, receipt, read } = setup(visible);
    const last = payment(80);
    last.isReversed = true;
    originals.push(last);
    logs.push(receipt(last));
    const { items } = await service.listFlows(tenant, {});
    expect(items).toMatchObject([
      { id: first.id, isReversed: false, remark: visible ? original : masked },
      { id: last.id, isReversed: true, remark: visible ? '测试-勿用-已付80.00元' : masked },
    ]);
    expect((await read()).flows).toMatchObject([{
      id: first.id, allocatedAmount: visible ? '-20.00' : REDACTED_MONEY, remark: visible ? original : masked,
    }]);
  });

  it('凭据原单后来有费用行：仍按原单遮蔽，但不增加关联单号', async () => {
    const { service, tenant, first, bill } = setup();
    Object.assign(bill, { items: [{ level2Code: 'deposit' }] });
    expect((await service.listFlows(tenant, {})).items).toMatchObject([{ id: first.id, remark: masked, linkedBills: [] }]);
  });

  it.each([false, true])('混入账头凭据的老押金分摊：仍按分摊显示和导回（可见收房价=%s）', async visible => {
    const { bill, first, read, tenant, service, excel, logs, importCell, tx } = setup();
    tenant.fieldMaskingConfig = { viewHouseJoePrice: visible, viewHouseDepositMoney: false };
    const item = { id: randomUUID(), tradeDirection: 'PAYABLE', itemTradeDate: bill.tradeDate, level2Code: 'deposit',
      amount: first.tradeAmount, realAmount: first.tradeAmount, couponMoney: 0, discountMoney: 0,
      earnestMoney: 0, rentFreeMoney: 0, lateMoney: 0, remark: original };
    const allocation = { bill, billItem: item, billItemId: item.id, allocatedAmount: item.amount };
    Object.assign(first, { allocations: [allocation], _count: { allocations: 1 } });
    Object.assign(bill, { billTerm: '押金', items: [item], flowAllocations: [{ ...allocation, flow: first }] });
    const [receipt] = logs.splice(0);
    const expectedRemark = visible ? original : masked;
    const expectedAmount = visible ? '20.00' : REDACTED_MONEY;
    const exportsBefore = new Map<string, unknown[]>();
    for (const mixed of [false, true]) {
      if (mixed) logs.push(receipt);
      const { flows } = await read();
      expect(flows).toMatchObject([{ id: first.id, billItemId: item.id, allocatedAmount: expectedAmount,
        remark: expectedRemark }]);
      expect((await service.listFlows(tenant, {})).items).toMatchObject([{ tradeAmount: expectedAmount, remark: expectedRemark,
        itemDetails: [{ allocatedAmount: expectedAmount, remark: expectedRemark }] }]);
      for (const viewMode of ['summary', 'items']) {
        const { buffer } = await excel.exportFlowsExcel(tenant, { viewMode });
        const rows = XLSX.utils.sheet_to_json(XLSX.read(buffer, { type: 'buffer' }).Sheets['第1页']);
        expect(rows).toMatchObject([{ 财务流水号: first.serialNumber, 实付金额: visible ? 20 : REDACTED_MONEY }]);
        if (mixed) expect(rows).toEqual(exportsBefore.get(viewMode));
        else exportsBefore.set(viewMode, rows);
      }
      expect(await importCell(flows[0].serialNumber, flows[0].remark!)).toMatchObject({ updatedCount: 0, errors: [] });
      expect([first.remark, first.version]).toEqual([original, 3]);
    }
    expect(tx.financialAuditLog.findMany).not.toHaveBeenCalled();
  });

  it.each([
    ['无凭据', ({ logs }) => { logs.length = 0; }],
    ['坏单号', ({ logs }) => { logs[0].afterState.billId = `${prefix}坏单号`; }],
    ['重复指向另一单', ({ logs }) => { logs.push({ ...logs[0], afterState: { ...logs[0].afterState, billId: randomUUID() } }); }],
    ['毛额不符', ({ first }) => { first.companyServiceFee = new Prisma.Decimal(1); }],
    ['跨店', ({ bill }) => { bill.storeId = DEMO_IDS.storeXuhui; }],
    ['跨企业凭据', ({ logs }) => { logs[0].companyId = DEMO_IDS.companyBeta; }],
    ['跨企业原单', ({ bill }) => { bill.companyId = DEMO_IDS.companyBeta; }],
    ['冲正派生流水', ({ first }) => { first.natureCode = 'REVERSAL'; first.reversedFromFlowId = randomUUID(); }],
  ] satisfies [string, (fixture: ReturnType<typeof setup>) => void][])('%s：不把首期原单加入备注权限判定', async (_kind, invalidate) => {
    const fixture = setup();
    invalidate(fixture);
    const { items } = await fixture.service.listFlows(fixture.tenant, {});
    expect(items).toMatchObject([{ id: fixture.first.id, tradeAmount: '20.00', remark: original, linkedBills: [] }]);
  });
});

type Bill = { id: string; billCode: string; version: number; billStatus: string; billTerm: string;
  receivableAmount: string; realAmount: string; debtAmount: string; contractId: string;
  flows: { id: string; billItemId: string | null; allocatedAmount: string }[];
  items: { id: string; level2Code: string; realAmount: string; subjectName: string }[] };
type Flow = { id: string; version: number; tradeAmount: string; serialNumber: string; isReversed: boolean;
  finalAuditStatus: string; remark: string | null;
  linkedBills: { billId: string; billCode: string }[] };

function detailRow(f: Flow, allocatedAmount: string, billItemId: string | null = null) {
  return { id: f.id, serialNumber: f.serialNumber, transactionAt, paymentMethodCode: 'cash',
    tradeDirection: 'PAYABLE', finalAuditStatus: f.finalAuditStatus, remark: f.remark, isReversed: false, allocatedAmount, billItemId };
}

describe('无明细房东分期逐笔核销与红冲 HTTP', () => {
  let app: NestFastifyApplication;
  let db: TenantPrismaService;
  let token: string;
  const housingIds: string[] = [];
  const paymentKeys: string[] = [];
  const userIds: string[] = [], positionIds: string[] = [];
  function inTx<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) { return db.withTenant(companyId, work); }
  async function request<T>(method: 'POST' | 'PUT' | 'GET', url: string, status: number, body?: object, key: string = randomUUID(), actor = token) {
    const res = await app.inject({
      method, url, headers: { ...(actor && { authorization: `Bearer ${actor}` }), 'idempotency-key': key,
        ...(body && { 'content-type': 'application/json' }) }, payload: body && JSON.stringify(body),
    });
    expect(res.statusCode, `${method} ${url}: ${res.json().error?.code ?? ''}`).toBe(status);
    if (status === 409) expect(res.json().error.code).toBe('STATE_TRANSITION_INVALID');
    return res.json().data as T;
  }
  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    db = app.get(TenantPrismaService);
    const login = await request<{ tokens: { accessToken: string } }>('POST', '/api/v1/auth/login', 200,
      { account: 'admin@demo.local', companyId, password: process.env.E2E_SEED_PASSWORD });
    token = login.tokens.accessToken;
    await request('PUT', '/api/v1/auth/work-context', 200, { mode: 'STORE', storeId });
  });
  afterAll(async () => {
    try {
      if (db) {
        const { cleanup } = await import(path.resolve(__dirname, '../../../scripts/post-deploy/cleanup-fixtures.mjs'));
        await inTx(async tx => {
          const originals = await tx.financeFlowRecord.findMany({ where: { companyId, idempotencyKey: { in: paymentKeys } }, select: { id: true } });
          const ids = originals.map(f => f.id);
          const reversals = { companyId, reversedFromFlowId: { in: ids } };
          const children = await tx.financeFlowRecord.findMany({ where: reversals, select: { id: true } });
          await tx.auditTodoAlert.deleteMany({ where: { companyId, entityId: { in: ids }, alertType: 'FLOW_REVERSED' } });
          await tx.domainOutboxEvent.deleteMany({ where: { companyId, aggregateId: { in: [...ids, ...children.map(f => f.id)] } } });
          await tx.financeFlowRecord.deleteMany({ where: reversals });
          await tx.financeFlowAllocation.deleteMany({ where: { companyId, flowId: { in: ids } } });
          await tx.financeFlowRecord.deleteMany({ where: { companyId, id: { in: ids } } });
          expect(await cleanup(tx, { prefix, housingIds })).toBeTruthy();
          await tx.companyMember.deleteMany({ where: { companyId, userId: { in: userIds } } });
          await tx.positionRole.deleteMany({ where: { companyId, id: { in: positionIds } } });
        });
        await db.runtime.userAccount.deleteMany({ where: { id: { in: userIds } } });
      }
    } finally { await app?.close(); }
  });
  const detail = (id: string) => request<Bill>('GET', `${bills}/${id}`, 200);
  async function register(price = '100.00') {
    const label = `${prefix}${housingIds.length}`;
    const house = await request<{ id: string; landlordContractId: string; rooms: { id: string }[] }>('POST', '/api/v1/housings/register', 201, {
      storeId, communityId: DEMO_IDS.communityAlpha1, businessType: 'WHOLE', trustType: 'LEASED_FROM_LANDLORD',
      houseCode: label, doorNumber: label, roomCount: 1, defaultPricingAmount: price, landlordNature: 'PERSONAL',
      landlordName: `${label}房东`, landlordPhone: `138${randomInt(10_000_000, 100_000_000)}`,
      hostingStartTime: '2032-01-01', hostingEndTime: '2032-01-31', joePrice: price, depositMoney: '100.00', paymentMethod: 1,
    });
    housingIds.push(house.id);
    const approvals = await inTx(tx => tx.approvalInstance.findMany({ where: { companyId, bizEntityId: house.landlordContractId, auditStatus: 'PENDING' } }));
    for (const a of approvals) await request('POST', `/api/v1/approvals/${a.id}/decision`, 200, { decision: 'APPROVE', version: a.version });
    async function find(term: string) {
      const rows = await request<Bill[]>('GET', `${bills}?keyword=${encodeURIComponent(label)}&tradeDirection=PAYABLE`, 200);
      const match = rows.filter(b => b.contractId === house.landlordContractId && b.billTerm === term && b.billStatus !== 'CANCELLED');
      expect(match).toHaveLength(1);
      return detail(match[0].id);
    }
    return { house, find, stage: await find('第1期') };
  }
  function pay(b: Bill, amount: string, key: string = randomUUID(), status = 200, method = 'cash') {
    paymentKeys.push(key);
    return request<Flow>('POST', `${bills}/${b.id}/settle`, status, { tradeAmount: amount, version: b.version,
      paymentMethodCode: method, transactionAt, evidencePictureUrls: ['https://example.invalid/测试-勿用-凭证.png'] }, key);
  }
  function batch(bs: Bill[], key: string = randomUUID(), status = 200) {
    paymentKeys.push(...bs.map(b => `${key}:${b.id}`));
    return request<{ generatedFlowIds: string[]; settledCount: number }>('POST', `${bills}/batch-settle`, status,
      { billIds: bs.map(b => b.id), paymentMethodCode: 'cash', transactionAt }, key);
  }
  function reverse(f: Pick<Flow, 'id' | 'version'>, key: string = randomUUID(), status = 200) {
    return request<Flow>('POST', `${flows}/${f.id}/reverse`, status, { version: f.version, reverseReason: reason }, key);
  }
  async function head(b: Bill, paid: string, debt: string, state: string) {
    expect(await detail(b.id)).toMatchObject({ billCode: b.billCode, receivableAmount: '100.00',
      realAmount: paid, debtAmount: debt, billStatus: state, items: [] });
    expect(await inTx(tx => tx.financeFlowAllocation.count({ where: { companyId, billId: b.id } }))).toBe(0);
  }
  async function list(b: Bill, paid: string, receivedWithoutFlow = false) {
    const rows = await request<Bill[]>('GET', `${bills}?keyword=${b.billCode}`, 200);
    expect(rows).toEqual([expect.objectContaining({ id: b.id, billCode: b.billCode, realAmount: paid, receivedWithoutFlow })]);
  }
  async function checkVoucher(b: Bill, flowId: string, amount: string) {
    const logs = await inTx(tx => tx.financialAuditLog.findMany({ where: { ...voucher, entityId: flowId } }));
    expect(logs.map(l => [l.afterState, l.deltaAmount?.toFixed(2)])).toEqual([[{ billId: b.id, tradeDirection: 'PAYABLE' }, amount]]);
  }
  function effects(b: Bill, flowId: string) {
    return inTx(async tx => ({
      bill: await tx.financeBill.findUniqueOrThrow({ where: { id: b.id }, include: { items: true, flowAllocations: true } }),
      original: await tx.financeFlowRecord.findUniqueOrThrow({ where: { id: flowId } }),
      reversals: await tx.financeFlowRecord.findMany({ where: { companyId, reversedFromFlowId: flowId } }),
      audits: await tx.financialAuditLog.count({ where: { companyId, entityId: flowId, actionCode: 'FLOW_REVERSED' } }),
      todos: await tx.auditTodoAlert.count({ where: { companyId, entityId: flowId, alertType: 'FLOW_REVERSED' } }),
      events: await tx.domainOutboxEvent.findMany({ where: { companyId, aggregateId: flowId, eventType: 'flow.reversed' } }),
    }));
  }
  it('真实 STORE + SELF_RELATED：同一原流只读者可查不能冲；有权者切店查空，切回才可冲', async () => {
    async function employee(label: string, codes: string[]) {
      const name = `${prefix}${label}`, account = `${name}@example.invalid`;
      const phone = `000${randomInt(10000000, 100000000)}`;
      const user = await db.runtime.userAccount.create({ data: { username: account, realName: name,
        passwordHash: hashPassword(process.env.E2E_SEED_PASSWORD!), phoneEncrypted: encryptPii(phone),
        phoneHash: hmacBlindIndex(phone), phoneMasked: maskPhone(phone) } });
      userIds.push(user.id);
      const { positionId, memberId } = await inTx(async tx => {
        const position = await tx.positionRole.create({ data: { companyId, roleCode: name, roleName: name,
          dataRange: 'STORE', viewHousingDataMode: 1, visibleRangePolicy: { create: { companyId,
            viewRefineDataMode: 1, primaryScopeMode: 'SELF_RELATED', canSeeStoreIds: [DEMO_IDS.storeXuhui] } } } });
        const perms = await tx.platformPermissionCatalog.findMany({ where: { authCode: { in: codes } } });
        await tx.positionPermission.createMany({ data: perms.map(p => ({ companyId, positionId: position.id, permissionId: p.id, authCode: p.authCode })) });
        const member = await tx.companyMember.create({ data: { companyId, storeId, userId: user.id,
          positionId: position.id, userNumber: name, displayName: name } });
        return { positionId: position.id, memberId: member.id };
      });
      positionIds.push(positionId);
      const login = await request<{ tokens: { accessToken: string } }>('POST', '/api/v1/auth/login', 200,
        { account, password: process.env.E2E_SEED_PASSWORD, companyId }, undefined, '');
      const actor = login.tokens.accessToken;
      const me = await request<{ authCodes: string[] }>('GET', '/api/v1/auth/me', 200, undefined, undefined, actor);
      expect(me).toMatchObject({ memberId, dataRange: 'STORE', isSuperManager: false, visibleRangePolicy: { primaryScopeMode: 'SELF_RELATED' } });
      expect([...me.authCodes].sort()).toEqual([...codes].sort());
      return { actor, memberId };
    }
    const view = [AUTH_CODES.FINANCE_BILL_VIEW, AUTH_CODES.FINANCE_FLOW_VIEW];
    const reader = await employee('只读', view), writer = await employee('红冲', [...view, AUTH_CODES.FINANCE_FLOW_REVERSE]);
    const { stage } = await register(), other = (await register()).stage;
    await inTx(tx => tx.financeBill.update({ where: { id: stage.id }, data: { salesmanMemberId: writer.memberId, helperMemberId: reader.memberId } }));
    const flow = await pay(stage, '20.00'), control = await pay(other, '20.00');
    expect((await effects(stage, flow.id)).original).toMatchObject({
      auditorMemberId: null, reviewerMemberId: null, cashierMemberId: null, finalAuditorMemberId: null,
    });
    const lookup = (actor: string, f: Flow) => request<Flow[]>('GET', `${flows}?keyword=${encodeURIComponent(f.serialNumber)}`, 200, undefined, undefined, actor);
    const post = (actor: string, f: Flow, status: number) => request('POST', `${flows}/${f.id}/reverse`, status,
      { version: f.version, reverseReason: reason }, undefined, actor);
    const switchStore = (id: string) => request('PUT', '/api/v1/auth/work-context', 200, { mode: 'STORE', storeId: id }, undefined, writer.actor);
    expect(await request<Bill>('GET', `${bills}/${stage.id}`, 200, undefined, undefined, reader.actor)).toMatchObject({ id: stage.id });
    await request('GET', `${bills}/${other.id}`, 404, undefined, undefined, writer.actor);
    expect(await lookup(reader.actor, flow)).toMatchObject([{ id: flow.id, linkedBills: [{ billId: stage.id, billCode: stage.billCode }] }]);
    await post(reader.actor, flow, 403);
    expect(await lookup(writer.actor, control)).toEqual([]);
    await post(writer.actor, control, 404);
    await switchStore(DEMO_IDS.storeXuhui);
    expect(await lookup(writer.actor, flow)).toEqual([]);
    await post(writer.actor, flow, 404);
    await head(stage, '20.00', '80.00', 'PARTIAL');
    await switchStore(storeId);
    expect(await lookup(writer.actor, flow)).toMatchObject([{ id: flow.id }]);
    await post(writer.actor, flow, 200);
    await head(stage, '0.00', '100.00', 'PENDING');
    expect(await lookup(writer.actor, flow)).toEqual([]);
    await head(other, '20.00', '80.00', 'PARTIAL');
  });
  it.each([['20.00', '80.00'], ['0.01', '99.99']])('单付 %s，同键仍是同一原流，红冲精确归零', async (amount, debt) => {
    const { stage: b } = await register();
    await head(b, '0.00', '100.00', 'PENDING');
    const key = randomUUID();
    const f = await pay(b, amount, key);
    expect((await pay(b, amount, key)).id).toBe(f.id);
    await head(b, amount, debt, 'PARTIAL');
    await checkVoucher(b, f.id, amount);
    const rev = await reverse(f);
    await head(b, '0.00', '100.00', 'PENDING');
    expect((await detail(b.id)).flows).toEqual([]);
    expect((await effects(b, f.id)).events.map(e => e.payload)).toEqual([{ reversalFlowId: rev.id, affectedBillIds: [b.id] }]);
    // 模拟随后不生成流水的账头实付，已冲原流的历史凭据不能让列表显示有流。
    await inTx(tx => tx.financeBill.update({ where: { id: b.id }, data: { realAmount: amount, debtAmount: debt, billStatus: 'PARTIAL' } }));
    await list(b, amount, true);
  });
  async function unposted(ids: string[]) {
    const rows = await request<Flow[]>('GET', `${flows}?cashierStatus=PENDING&natureCode=NORMAL&startDate=2032-01-01&endDate=2032-01-01&pageSize=100`, 200);
    const found = rows.filter(f => ids.includes(f.id));
    expect(found).toHaveLength(ids.length);
    return found;
  }
  it('同批两张等额单按完整单号选流，只重开重算后的指定新单', async () => {
    const { house, stage: old, find } = await register('90.00');
    const landlord = await request<{ version: number }>('GET', `/api/v1/housings/${house.id}/landlord-detail`, 200);
    await request('PUT', `/api/v1/housings/${house.id}/landlord`, 200, { version: landlord.version, joePrice: '100.00', needRemakeBill: true });
    const a = await find('第1期'), b = (await register()).stage;
    expect(a.id).not.toBe(old.id);
    const cancelled = await detail(old.id);
    expect(cancelled.billStatus).toBe('CANCELLED');
    const key = randomUUID();
    const paid = await batch([a, b], key);
    expect(paid.settledCount).toBe(2);
    expect((await batch([a, b], key)).generatedFlowIds.sort()).toEqual([...paid.generatedFlowIds].sort());
    const found = await unposted(paid.generatedFlowIds);
    for (const bill of [a, b]) {
      await head(bill, '100.00', '0.00', 'SETTLED');
      const flow = found.find(f => f.linkedBills.length === 1 && f.linkedBills[0].billCode === bill.billCode);
      expect(flow?.tradeAmount).toBe('100.00');
      expect(flow?.linkedBills).toEqual([{ billId: bill.id, billCode: bill.billCode }]);
      await checkVoucher(bill, flow!.id, '100.00');
    }
    const other = await effects(b, found.find(f => f.linkedBills[0].billCode === b.billCode)!.id);
    await reverse(found.find(f => f.linkedBills[0].billCode === a.billCode)!);
    await head(a, '0.00', '100.00', 'PENDING');
    expect(await effects(b, other.original.id)).toEqual(other);
    expect(await detail(old.id)).toEqual(cancelled);
  });
  it('单付 20、批付 80，只冲后笔；红冲同键重放、换键拒绝均不再写账', async () => {
    const { stage: b } = await register();
    const f = await pay(b, '20.00');
    await head(b, '20.00', '80.00', 'PARTIAL');
    await list(b, '20.00');
    const firstRow = detailRow(f, '-20.00');
    expect(await detail(b.id)).toMatchObject({ receivedWithoutFlow: false, flows: [firstRow] });
    const first = (await effects(b, f.id)).original;
    const { generatedFlowIds } = await batch([b]);
    expect(generatedFlowIds).toHaveLength(1);
    await head(b, '100.00', '0.00', 'SETTLED');
    await list(b, '100.00');
    const [last] = await unposted(generatedFlowIds);
    expect(last.linkedBills.map(l => l.billCode)).toEqual([b.billCode]);
    expect(last.tradeAmount).toBe('80.00');
    const paid = await detail(b.id);
    expect(paid.flows).toHaveLength(2);
    expect(paid.flows).toEqual(expect.arrayContaining([firstRow, detailRow(last, '-80.00')]));
    await checkVoucher(b, f.id, '20.00');
    await checkVoucher(b, last.id, '80.00');
    const key = randomUUID();
    const rev = await reverse(last, key);
    await head(b, '20.00', '80.00', 'PARTIAL');
    expect((await detail(b.id)).flows).toEqual([firstRow]);
    await list(b, '20.00');
    const after = await effects(b, last.id);
    expect(after).toMatchObject({ todos: 1, audits: 1, original: { isReversed: true },
      reversals: [{ id: rev.id }], events: [{ payload: { affectedBillIds: [b.id], reversalFlowId: rev.id } }] });
    expect((await reverse(last, key)).id).toBe(rev.id);
    await reverse(after.original, randomUUID(), 409);
    expect(await effects(b, last.id)).toEqual(after);
    expect((await effects(b, f.id)).original).toEqual(first);
  });
  it.each(['重复凭据', '凭据与分摊并存', '待付少一分', '已付多一分'])('%s：409 且整笔无副作用', async kind => {
    const { stage, find } = await register();
    const b = kind === '凭据与分摊并存' ? await find('押金') : stage;
    const f = await pay(b, '20.00');
    const allocationRows = [detailRow(f, '20.00', b.items[0]?.id)];
    if (kind === '凭据与分摊并存') expect((await detail(b.id)).flows).toEqual(allocationRows);
    await inTx(async tx => {
      if (kind.endsWith('一分')) {
        await tx.financeBill.update({ where: { id: b.id }, data: { debtAmount: '79.99', ...(kind === '已付多一分' && { realAmount: '20.01' }) } });
      } else {
        await tx.financialAuditLog.create({ data: { ...voucher, entityId: f.id, deltaAmount: '20.00', afterState: { billId: b.id, tradeDirection: 'PAYABLE' } } });
      }
    });
    const before = await effects(b, f.id);
    if (kind === '凭据与分摊并存') expect((await detail(b.id)).flows).toEqual(allocationRows);
    await reverse(f, randomUUID(), 409);
    expect(await effects(b, f.id)).toEqual(before);
  });
  it.each(['单付', '批付'])('缺行押金拒绝%s：不写头、流或凭据', async kind => {
    const b = await (await register()).find('押金');
    expect(b.items.map(i => i.level2Code)).toEqual(['deposit']);
    await inTx(tx => tx.financeBillItem.delete({ where: { id: b.items[0].id } }));
    const before = await detail(b.id);
    const n = () => inTx(tx => tx.financialAuditLog.count({ where: { ...voucher, afterState: { path: ['billId'], equals: b.id } } }));
    expect(await n()).toBe(0);
    const key = randomUUID();
    if (kind === '单付') await pay(before, '20.00', key, 409);
    else await batch([before], key, 409);
    expect(await detail(b.id)).toEqual(before);
    expect(await inTx(tx => tx.financeFlowRecord.count({ where: { companyId, idempotencyKey: { in: [key, `${key}:${b.id}`] } } }))).toBe(0);
    expect(await n()).toBe(0);
  });
  it('完整房东押金仍走原分摊，无专用凭据', async () => {
    const b = await (await register()).find('押金');
    const f = await pay(b, '100.00');
    const paid = await effects(b, f.id);
    expect(paid.bill.flowAllocations.map(a => [a.billItemId, a.allocatedAmount.toFixed(2)])).toEqual([[b.items[0].id, '100.00']]);
    expect((await detail(b.id)).items.map(i => i.realAmount)).toEqual(['100.00']);
    expect(await inTx(tx => tx.financialAuditLog.count({ where: { ...voucher, entityId: f.id } }))).toBe(0);
    await reverse(f);
    expect(await detail(b.id)).toMatchObject({ realAmount: '0.00', debtAmount: '100.00', billStatus: 'PENDING', items: [{ realAmount: '0.00' }] });
  });
  it.each([false, true])('带明细定金线上收 100，按毛额冲回；已退款作废=%s', async cancelled => {
    const { house } = await register();
    const roomId = house.rooms[0].id;
    const feeSubjectId = await inTx(async tx => (await tx.feeSubject.findFirstOrThrow({ where: { companyId, subjectCode: 'deposit' } })).id);
    const b = await request<Bill>('POST', bills, 201, {
      storeId, housingId: house.id, roomId, tradeDirection: 'RECEIVABLE', sourceType: 'DEPOSIT_EARNEST',
      counterpartyType: 'TENANT', counterpartyName: `${prefix}定金客`, tradeDate: '2032-01-01',
      items: [{ feeSubjectId, amount: '100.00', itemTradeDate: '2032-01-01', costBearingParty: 'TENANT' }],
    });
    const f = await pay(await detail(b.id), '100.00', randomUUID(), 200, 'online_collect');
    expect(f).toMatchObject({ tradeAmount: '99.70', companyServiceFee: '0.30' });
    if (cancelled) {
      expect(await inTx(async tx => {
        const bill = await tx.financeBill.findUniqueOrThrow({ where: { id: b.id } });
        return applyEarnestRefundAccountingInTx(tx, roomId, bill, { receivableAmount: bill.receivableAmount,
          refundableAmount: bill.receivableAmount, usedAmount: new Prisma.Decimal(0) }, bill.receivableAmount);
      })).toBe('CANCELLED');
    }
    await reverse(f);
    const after = await detail(b.id);
    expect(after).toMatchObject({ realAmount: '0.00', debtAmount: cancelled ? '0.00' : '100.00', billStatus: cancelled ? 'CANCELLED' : 'PENDING' });
    expect(after.items.map(i => i.realAmount)).toEqual(['0.00', '0.00']);
    expect(after.items.filter(i => i.subjectName === '信息技术服务费（商户）')).toHaveLength(1);
    expect((await effects(b, f.id)).bill.isInvalid).toBe(cancelled);
  });
});

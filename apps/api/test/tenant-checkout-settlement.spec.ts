import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import XLSX from 'xlsx';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  AUTH_CODES,
  buildDefaultCompanyCoreFieldConfig,
  buildDefaultPositionCorePermissions,
} from '@mengine/contracts';
import { Prisma, type TradeDirection } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import {
  REDACTED_MONEY,
  REDACTED_PHONE,
  TENANT_CHECKOUT_FUTURE_REFUND,
  calculateTenantCheckoutSettlement,
  encryptPii,
  hashPassword,
  hmacBlindIndex,
  maskBankAccount,
  maskPersonName,
  maskPhone,
  redactSettlementCommentNumbers,
  toMoneyStr,
  type TenantCheckoutSettlementLine,
} from '@mengine/domain-rules';
import { sortBillItemsForSettlement } from '../src/modules/finance/finance-settlement-order';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { finalizeCheckoutInTx, type TenantCheckoutSettlementLineInput } from '../src/modules/contract/checkout-finalizer';
import { checkoutExchange, verifyConfirmedPayment } from '../src/modules/contract/exchange-deposit';
import { redactTenantCheckoutSettlementForActor, resolveTenantV2CheckoutSettlement } from '../src/modules/contract/tenant-checkout-runtime';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

function requireE2ESeedPassword(): string {
  const value = process.env.E2E_SEED_PASSWORD;
  if (!value) {
    throw new Error('E2E_SEED_PASSWORD must be set for tenant-checkout-settlement.spec.ts');
  }
  return value;
}

const STAFF_PASSWORD = requireE2ESeedPassword();
// seedCleanRoomDemo 使用固定演示密码；环境变量用于本 spec 新建的员工账号。
const DEMO_ADMIN_PASSWORD = 'DemoPass123!';
const SEASON_START = '2026-11-27';
const SEASON_END = '2027-02-26';
const CHECKOUT_DATE = '2026-11-27';
const FUTURE_EXCHANGE_DATE = '2026-11-28';
const PERIOD_END_CHECKOUT = '2027-02-26';

describe('租客退房结算 API 脱敏与注释', () => {
  const settlement = calculateTenantCheckoutSettlement({
    depositHeld: '600.00',
    proratedRent: {
      collectedAmount: '1500.00',
      periodStart: '2026-11-27',
      periodEnd: '2027-02-26',
      checkoutDate: '2026-11-27',
    },
    propertyMgmt: {
      collectedAmount: '160.00',
      periodStart: '2026-11-27',
      periodEnd: '2027-02-26',
      checkoutDate: '2026-11-27',
    },
    unpaidDebt: '0.00',
    prepaidElectricity: { quantity: '80.00', unitPrice: '0.60', checkoutDate: '2026-11-27' },
  });

  it('R6-注释内金额数字一并遮蔽', () => {
    const sample = settlement.refundLines[0]?.comment ?? '';
    expect(redactSettlementCommentNumbers(sample)).not.toMatch(/\d/);
  });

  it('R6-无金额权限时结算行与合计为***', () => {
    const redacted = redactTenantCheckoutSettlementForActor({
      actor: {
        isSuperManager: false,
        fieldFlags: { viewLeasePrice: false, viewTenantsDepositMoney: false },
        companyCoreConfig: buildDefaultCompanyCoreFieldConfig(),
        positionCorePerms: buildDefaultPositionCorePermissions(false),
      },
      businessType: 'WHOLE',
      settlement,
    });
    expect(redacted.refundTotal).toBe(REDACTED_MONEY);
    expect(redacted.settlementDisplayTotal).toBe(REDACTED_MONEY);
    expect(redacted.moneyVisible).toBe(false);
    expect(redacted.refundLines.every((l) => l.amount === REDACTED_MONEY)).toBe(true);
  });

  it('金额核对1-展示合计', () => {
    expect(settlement.settlementDisplayTotal).toBe('-2289.96');
    expect(settlement.netRefundOrCollect).toBe('2289.96');
  });
});

it('分摊读取乱序明细：同向优先，再按科目与 ID 排序，保留原单顺序', () => {
  const row = (id: string, level2Code: string, tradeDirection: TradeDirection = 'PAYABLE') =>
    ({ id, level1Code: '121', level2Code, tradeDirection });
  const items = [
    row('offset', 'deposit', 'RECEIVABLE'),
    row('rent-b', 'rent'),
    row('deposit', 'deposit'),
    row('rent-a', 'rent'),
  ];
  const ordered = sortBillItemsForSettlement({ tradeDirection: 'PAYABLE', items });
  expect(ordered.map((item) => item.id)).toEqual(['deposit', 'rent-a', 'rent-b', 'offset']);
  expect(items.map((item) => item.id)).toEqual(['offset', 'rent-b', 'deposit', 'rent-a']);
});

describe('权限码回归', () => {
  it('退房权限码仍存在', () => {
    expect(AUTH_CODES.CONTRACT_TREATY_CHECKOUT).toBe('contract:treaty:checkout');
  });
});

describe('无库：已确认应退押金的取消凭据', () => {
  function paymentFixture(legacy: boolean) {
    const money = (amount: number) => new Prisma.Decimal(amount);
    const companyId = '测试-勿用-企业';
    const child = '测试-勿用-B';
    const checkoutAt = new Date(CHECKOUT_DATE);
    const contractStart = new Date(FUTURE_EXCHANGE_DATE);
    const contract = { id: child, companyId, contractStart, checkoutAt, contractStatus: 'SETTLED_CLOSED',
      rentType: 'TENANT_RECEIVABLE', contractNature: 'ROOM_EXCHANGE', depositMoney: money(3500) };
    function depositBill(contractId: string, amount: number, received: number) {
      const id = `${contractId}-来源单`;
      const item = { id: `${id}-押金`, companyId, billId: id, level1Code: '121', level2Code: 'deposit',
        currentRefundContractId: received ? child : null, tradeDirection: 'RECEIVABLE',
        amount: money(amount), realAmount: money(received), arrearsCarryMoney: money(0) };
      const allocations = received ? [{ id: `${id}-分摊`, flowId: `${id}-流水`, billId: id, billItemId: item.id,
        companyId, allocatedAmount: money(received), flow: { companyId, tradeDirection: 'RECEIVABLE',
          natureCode: 'NORMAL', isReversed: false } }] : [];
      return { id, billCode: `${id}-编号`, companyId, contractId, sourceType: 'CONTRACT_CYCLE',
        counterpartyType: 'TENANT', tradeDirection: 'RECEIVABLE', billStatus: received ? 'SETTLED' : 'CANCELLED',
        receivableAmount: item.amount, realAmount: item.realAmount, debtAmount: money(amount - received),
        billPeriodStart: contractStart as Date | null, tradeDate: contractStart, version: 2, deletedAt: null, isInvalid: false,
        items: [item], flowAllocations: allocations };
    }
    const main = depositBill('测试-勿用-A', 3000, 3000);
    const future = depositBill(child, 500, 0);
    const sources = [main, future].map(b => ({ itemId: b.items[0].id, billId: b.id,
      contractId: b.contractId, amount: toMoneyStr(b.receivableAmount),
      receipts: b.flowAllocations.map(a => ({ id: a.id, flowId: a.flowId, amount: toMoneyStr(a.allocatedAmount) })) }));
    const exchange = { mode: 'RE_SIGN', newContractId: child, exchangeDeposit: {
      version: 1, sources: [sources[0]], openedItemId: sources[1].itemId, openedAmount: '500.00',
      contractIds: [main.contractId, child], roomIds: [],
    } };
    const bill = { id: '测试-勿用-结算单', companyId, contractId: child, tradeDate: checkoutAt,
      sourceType: 'CHECKOUT_SETTLEMENT', tradeDirection: 'PAYABLE', receivableAmount: money(3000),
      debtAmount: money(3000), realAmount: money(0) } as const;
    const cancellation = { billId: future.id, billCode: future.billCode, itemId: sources[1].itemId,
      from: 'PENDING', to: 'CANCELLED', version: 2 };
    const topUp = { itemId: sources[1].itemId, carried: '0.00', remaining: legacy ? '500.00' : '0.00',
      ...(!legacy ? { cancellation: cancellation as typeof cancellation | null } : {}) };
    const confirmation = { billId: bill.id, direction: 'PAYABLE', amount: '3000.00', consumedSources: sources,
      topUps: [topUp], transfers: [] as { billId: string; carry: string; remaining: string }[] };
    const tx = {
      financialAuditLog: {
        findFirst: vi.fn(async ({ where }) => {
          if (where.actionCode === 'CONTRACT_ROOM_EXCHANGED') return { afterState: exchange };
          if (where.actionCode === 'CONTRACT_CHECKOUT_EXECUTED') return { afterState: { exchangeConfirmation: confirmation } };
          return null;
        }),
        findMany: vi.fn().mockResolvedValue([]),
      },
      domainOutboxEvent: { findFirst: vi.fn().mockResolvedValue(null) },
      contractTreaty: { findUniqueOrThrow: vi.fn().mockResolvedValue(contract) },
      contractRentStage: { findFirst: vi.fn().mockResolvedValue({ id: '测试-勿用-首期' }) },
      approvalInstance: { findFirst: vi.fn().mockResolvedValue(null) },
      financeBill: { findFirst: vi.fn().mockResolvedValue(null), findMany: vi.fn().mockResolvedValue([main, future]) },
      financeFlowAllocation: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValue(null) },
      financeBillItem: { findMany: vi.fn().mockResolvedValue([
        { id: `${bill.id}-明细`, tradeDirection: 'PAYABLE', amount: money(3000), realAmount: money(0) },
      ]) },
    };
    return { check: () => verifyConfirmedPayment(tx as unknown as Prisma.TransactionClient, bill),
      main, future, exchange, confirmation, topUp, cancellation, contract, tx };
  }

  it.each([false, true])('首单确由起租前退房取消且从未收款：允许原单付款（旧格式=%s）', async legacy => {
    const f = paymentFixture(legacy);
    // 无账期起日时，沿用终结事务的应收日截止条件。
    f.future.billPeriodStart = null;
    const snapshot = structuredClone(f.confirmation);
    await expect(f.check()).resolves.toBeUndefined();
    expect(f.confirmation).toEqual(snapshot);
  });

  it.each([true, false])('终结审计只清零本次实际取消的补差（取消结果命中=%s）', async hit => {
    const { contract, exchange, future, main, tx: ledger } = paymentFixture(false);
    const active = { ...contract, lifecycleVersion: 2, checkoutAt: null, contractStatus: 'ACTIVE' };
    future.version = 1;
    future.billStatus = hit ? 'PENDING' : 'BAD_DEBT';
    // 两种情况都返回取消成功；只有返回的单号命中补差时才清零。
    const cancelled = [{ id: hit ? future.id : '测试-勿用-另一期', billCode: hit ? future.billCode : '测试-勿用-另一期单号', version: 2 }];
    const audit = vi.fn();
    const tx = {
      ...ledger, $queryRaw: vi.fn(), $executeRaw: vi.fn(),
      contractTreaty: { findFirst: vi.fn().mockResolvedValue(active), update: vi.fn() },
      financeBill: { ...ledger.financeBill, create: vi.fn().mockResolvedValue({ id: '测试-勿用-结算单' }),
        findMany: vi.fn(({ include, where }) => include ? [main, future] : where.sourceType ? [future] : []),
        updateMany: vi.fn().mockResolvedValue({ count: cancelled.length }), updateManyAndReturn: vi.fn().mockResolvedValue(cancelled) },
      financeBillItem: { findMany: vi.fn().mockResolvedValue(future.items), create: vi.fn() },
      financeFlowAllocation: { findMany: vi.fn().mockResolvedValue(main.flowAllocations) },
      feeSubject: { findFirst: vi.fn().mockResolvedValue({ id: '测试-勿用-押金科目', groupCode: '121', subjectCode: 'deposit' }) },
      financialAuditLog: { ...ledger.financialAuditLog, create: audit,
        findFirst: vi.fn(({ where }) => where.actionCode === 'CONTRACT_ROOM_EXCHANGED' ? { afterState: exchange } : null) },
      domainOutboxEvent: { create: vi.fn() },
    } as unknown as Prisma.TransactionClient;
    const c = await tx.contractTreaty.findFirst({ where: { id: contract.id } });
    const params = { contractId: contract.id, checkoutTypeCode: 'normal_expire', actualCheckoutDate: CHECKOUT_DATE };
    const trial = await resolveTenantV2CheckoutSettlement(tx, c!, params, '0.00', {
      exchange: await checkoutExchange(tx, c!, false), unpaidBills: [], previewOnly: true,
    });
    await finalizeCheckoutInTx(tx, contract.companyId, '测试-勿用-经办人', undefined, { ...params, previewBillLineKeys: trial.billLineKeys });
    const itemId = future.items[0].id;
    expect(audit.mock.calls[0][0].data.afterState.exchangeConfirmation).toMatchObject({
      amount: '3000.00', transfers: [], topUps: [{ itemId, carried: '0.00', remaining: hit ? '0.00' : '500.00',
        cancellation: hit ? { billId: future.id, billCode: future.billCode, itemId, from: 'PENDING', to: 'CANCELLED', version: 2 } : null }],
    });
  });

  it.each([
    ['新单明确未取消', false, (f) => { f.topUp.cancellation = null; f.topUp.remaining = '500.00'; }],
    ['新单取消单号不符', false, (f) => { f.cancellation.billCode += '-其他'; }],
    ['新单取消后又恢复', false, (f) => { f.future.billStatus = 'PENDING'; }],
    ['新单首单已有结转', false, (f) => { f.confirmation.transfers.push({ billId: f.future.id, carry: '1.00', remaining: '499.00' }); }],
    ['补差行分摊错挂其他单头', false, (f) => {
      f.tx.financeFlowAllocation.findFirst.mockImplementation(({ where }) =>
        where.billItemId === f.topUp.itemId ? { id: '测试-勿用-错链分摊' } : null);
    }],
    ['主押金原流已冲正', false, (f) => { f.main.flowAllocations[0].flow.isReversed = true; }],
    ['未记录承接主押金', false, (f) => { f.confirmation.consumedSources.shift(); }],
    ['换房模式缺失', true, (f) => { f.exchange.mode = ''; }],
    ['旧单首期已到期', true, (f) => { f.future.billPeriodStart = f.contract.checkoutAt; }],
    ['旧单退房日期不符', true, (f) => { f.contract.checkoutAt = new Date('2026-11-26'); }],
    ['旧单多一次版本变化', true, (f) => { f.future.version++; }],
    ['旧单补差余额矛盾', true, (f) => { f.topUp.remaining = '0.00'; }],
    ['旧单终结前补差有分摊', true, (f) => { f.confirmation.consumedSources[1].receipts.push(...f.confirmation.consumedSources[0].receipts); }],
  ] satisfies [string, boolean, (f: ReturnType<typeof paymentFixture>) => void][])('%s：拒付', async (_name, legacy, change) => {
    const f = paymentFixture(legacy);
    change(f);
    await expect(f.check()).rejects.toMatchObject({ status: 409, message: '押金无法承接，请转财务复核' });
  });
});

type SettlementView = {
  settlementDisplayTotal: string;
  netRefundOrCollect: string;
  refundTotal: string;
  deductTotal: string;
  moneyVisible: boolean;
  refundLines: TenantCheckoutSettlementLine[];
  deductLines: TenantCheckoutSettlementLine[];
};

type PreviewData = {
  contractId?: string;
  depositHeld: string;
  proratedRentAmount: string;
  unpaidBillsTotal: string;
  extraDeductTotal: string;
  extraRefundTotal: string;
  netRefundOrCollect: string;
  settlementDirection: string;
  unpaidBills: Array<{
    id: string;
    billCode: string;
    billTerm: string | null;
    tradeDirection: string;
    debtAmount: string;
  }>;
  contractStatus?: string;
  id?: string;
  version?: number;
  tokens?: { accessToken?: string };
  settlement?: SettlementView;
  canConfirmCheckout?: boolean;
  lifecycleVersion?: number;
  previewBillLineKeys?: string;
};

type ApiResult = {
  status: number;
  json: {
    data?: PreviewData | Record<string, unknown>;
    error?: { code?: string; message?: string };
  };
};

function previewOf(result: ApiResult): PreviewData {
  if (!result.json.data || Array.isArray(result.json.data)) {
    throw new Error(`退房预览响应不是对象，状态 ${result.status}`);
  }
  return result.json.data as PreviewData;
}

/**
 * 验收口径：docs/qft-replica/acceptance/batch3-tenant-checkout.md
 */

describe('租客退房 v2 权限清单与金额核对', () => {
  let app: NestFastifyApplication;
  let tenantPrisma: TenantPrismaService;
  let adminToken = '';
  let betaToken = '';
  let financeToken = '';
  let managerToken = '';
  let salesmanToken = '';
  let salesmanMemberId = '';
  let readOnlyToken = '';
  let asymmetricToken = '';
  let noCheckoutToken = '';
  let otherStoreToken = '';
  let sharedPudongId = '';
  let sharedXuhuiId = '';
  let salesmanContractId = '';
  let readOnlyContractId = '';
  let asymmetricTenantId = '';
  let v1TenantId = '';
  const contractIds: string[] = [];
  const housingIds: string[] = [];
  const roomIds: string[] = [];
  const roomArrearsFixtures: Array<{ roomId: string; id: string }> = [];
  const roomArrearsSubjectIds: string[] = [];
  const issue252OutboxIds: string[] = [];
  const flowIds: string[] = [];
  const positionIds: string[] = [];
  const userIds: string[] = [];
  const memberIds: string[] = [];
  let phoneSeq = 3000;
  let staffSeq = 0;
  let originalGateExisted = false;
  let originalGatePayload: Prisma.JsonValue | null = null;

  const gateWhere = {
    companyId_scopeType_scopeId_ruleDomain_ruleKey: {
      companyId: DEMO_IDS.companyAlpha,
      scopeType: 'COMPANY' as const,
      scopeId: DEMO_IDS.companyAlpha,
      ruleDomain: 'AUDIT_GATE' as const,
      ruleKey: 'contract_gates',
    },
  };

  type MoneyMode = 'all' | 'none' | 'tenant-only' | 'landlord-rent-only';

  async function req(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    opts?: { token?: string; body?: unknown; headers?: Record<string, string> },
  ): Promise<ApiResult> {
    const res = await app.inject({
      method,
      url,
      headers: {
        ...(opts?.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts?.body ? { 'content-type': 'application/json' } : {}),
        ...(opts?.headers ?? {}),
      },
      payload: opts?.body ? JSON.stringify(opts.body) : undefined,
    });
    const text = res.body;
    const json = text ? (JSON.parse(text) as ApiResult['json']) : {};
    return { status: res.statusCode, json };
  }

  function nextPhone(): string {
    phoneSeq += 1;
    return `138${String(phoneSeq).padStart(8, '0')}`;
  }

  function moneyFlags(mode: MoneyMode) {
    if (mode === 'all') {
      return { landlordRent: true, landlordDeposit: true, tenantRent: true, tenantDeposit: true };
    }
    if (mode === 'tenant-only') {
      return { landlordRent: false, landlordDeposit: false, tenantRent: true, tenantDeposit: true };
    }
    if (mode === 'landlord-rent-only') {
      return { landlordRent: true, landlordDeposit: false, tenantRent: false, tenantDeposit: false };
    }
    return { landlordRent: false, landlordDeposit: false, tenantRent: false, tenantDeposit: false };
  }

  function coreSlice(mode: MoneyMode) {
    const flags = moneyFlags(mode);
    return {
      landlordFields: {
        landlordName: false,
        landlordPhone: false,
        landlordIdCard: false,
        purchasePrice: flags.landlordRent,
        houseDeposit: flags.landlordDeposit,
        bankCardNo: false,
        bankName: false,
        payeeName: false,
      },
      tenantFields: {
        tenantName: false,
        tenantPhone: false,
        idNumber: false,
        tenantAddress: true,
        leasePrice: flags.tenantRent,
        tenantDeposit: flags.tenantDeposit,
      },
      creatorSelfBypass: false,
      salesmanSelfBypass: false,
      butlerSelfBypass: false,
    };
  }

  function visibleRange(storeIds: string[]) {
    return {
      viewRefineDataMode: 1,
      primaryScopeMode: 'ALL',
      canSeeCityIds: [],
      canSeeStoreIds: storeIds,
      canSeeStoreGroupIds: [],
      canSeeOtherDepositStatus: false,
      canSeeOtherTreatCheckOut: false,
      canSeeOtherTreatBarter: false,
      canSeeOtherTreatSublease: false,
      canSeeRoomIsFreeze: false,
      otherStoreCityIds: [],
      otherStoreIds: [],
      otherStoreGroupIds: [],
      otherStoreNotRented: false,
      otherStoreOneselfDepositStatus: false,
      otherStoreOneselfAlreadyRented: false,
      otherStoreOneselfAlreadyRecv: false,
      otherStoreOtherTreatCheckOut: false,
      otherStoreOtherTreatBarter: false,
      otherStoreOtherTreatSublease: false,
      otherStoreRoomIsFreeze: false,
    };
  }

  async function createStaff(input: {
    code: string;
    dataRange: 'SELF' | 'STORE' | 'COMPANY';
    authCodes: string[];
    money: MoneyMode;
    storeId: string;
    departmentId: string;
    displayName: string;
    fieldMaskingConfig?: Record<string, boolean>;
    coreTenantFields?: Partial<ReturnType<typeof coreSlice>['tenantFields']>;
  }): Promise<{ token: string; memberId: string }> {
    staffSeq += 1;
    const flags = moneyFlags(input.money);
    const baseSlice = coreSlice(input.money);
    const slice = {
      ...baseSlice,
      tenantFields: { ...baseSlice.tenantFields, ...input.coreTenantFields },
    };
    const pos = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `TC-${input.code}-${staffSeq}`,
        roleName: input.displayName,
        dataRange: input.dataRange,
        viewHousingDataMode: 1,
        authCodes: input.authCodes,
        fieldMaskingConfig: {
          viewHouseJoePrice: flags.landlordRent,
          viewHouseDepositMoney: flags.landlordDeposit,
          viewLeasePrice: flags.tenantRent,
          viewTenantsDepositMoney: flags.tenantDeposit,
          viewHouseName: false,
          viewHousePhone: false,
          viewTenantsName: true,
          viewTenantsPhone: true,
          viewIdCard: false,
          viewAccountNumber: false,
          viewTransferBank: false,
          viewTransferAccounts: false,
          ...input.fieldMaskingConfig,
        },
        corePermissions: {
          WHOLE: slice,
          JOINT: slice,
          CENTRALIZED: slice,
        },
        visibleRangePolicy: visibleRange([input.storeId]),
      },
    });
    expect(pos.status).toBe(201);
    const positionId = previewOf(pos).id as string;
    positionIds.push(positionId);
    const userId = randomUUID();
    const memberId = randomUUID();
    userIds.push(userId);
    memberIds.push(memberId);
    const username = `tc-${input.code}-${staffSeq}@demo.local`;
    await tenantPrisma.runtime.userAccount.create({
      data: {
        id: userId,
        username,
        realName: input.displayName,
        phoneEncrypted: `enc-${userId}`,
        phoneHash: `ph-${userId}`,
        phoneMasked: '138****0000',
        passwordHash: hashPassword(STAFF_PASSWORD),
        status: 'ACTIVE',
      },
    });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: memberId,
          companyId: DEMO_IDS.companyAlpha,
          userId,
          displayName: input.displayName,
          userNumber: `TC-${input.code}-${staffSeq}`,
          departmentId: input.departmentId,
          storeId: input.storeId,
          positionId,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: username, password: STAFF_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.status).toBe(200);
    return { token: previewOf(login).tokens?.accessToken as string, memberId };
  }

  async function insertHousing(
    memberId: string,
    storeId: string = DEMO_IDS.storePudong,
    businessType: 'WHOLE' | 'JOINT' = 'WHOLE',
  ): Promise<string> {
    const id = randomUUID();
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.housing.create({
        data: {
          id,
          companyId: DEMO_IDS.companyAlpha,
          storeId,
          groupId: storeId === DEMO_IDS.storeXuhui ? DEMO_IDS.groupXuhuiA : DEMO_IDS.groupPudongB,
          communityId: DEMO_IDS.communityAlpha1,
          businessType,
          houseCode: `FY-TC-${id.slice(0, 8)}`,
          doorNumber: `测试-勿用-${id.slice(0, 4)}`,
          salesmanMemberId: memberId,
          helperMemberId: memberId,
          butlerMemberId: memberId,
          creatorMemberId: memberId,
        },
      });
    });
    housingIds.push(id);
    return id;
  }

  async function insertTenantSeasonV2Fixture(input: {
    label: string;
    businessType?: 'WHOLE' | 'JOINT';
    housingId?: string;
    storeId?: string;
    memberId?: string | null;
    depositMoney?: string;
    rentCollected?: string;
    mgmtCollected?: string;
    lifecycleVersion?: 1 | 2;
    contractStatus?: 'ACTIVE' | 'SETTLED_CLOSED';
    withSeasonBill?: boolean;
    periodStart?: string;
    periodEnd?: string;
    contractEnd?: string;
    paymentMethodCode?: string;
    rentPrice?: string;
  }): Promise<{
    id: string;
    version: number;
    name: string;
    housingId: string;
    roomId: string;
    storeId: string;
  }> {
    const storeId = input.storeId ?? DEMO_IDS.storePudong;
    const memberId = input.memberId ?? DEMO_IDS.memberAlphaAdmin;
    const businessType = input.businessType ?? 'WHOLE';
    const housingId = input.housingId ?? (await insertHousing(memberId, storeId, businessType));
    const roomNumber = businessType === 'JOINT' ? `合租-${input.label}` : `整租-${input.label}`;
    const depositMoney = input.depositMoney ?? '600.00';
    const rentCollected = input.rentCollected ?? '1500.00';
    const rentPrice = input.rentPrice ?? rentCollected;
    const mgmtCollected = input.mgmtCollected ?? '160.00';
    const paymentMethodCode = input.paymentMethodCode ?? 'quarterly';
    const lifecycleVersion = input.lifecycleVersion ?? 2;
    const withSeasonBill = input.withSeasonBill ?? lifecycleVersion === 2;
    const periodStart = input.periodStart ?? SEASON_START;
    const periodEnd = input.periodEnd ?? SEASON_END;
    const id = randomUUID();
    const roomId = randomUUID();
    const phone = nextPhone();
    const name = `测试-勿用 李四-${input.label}`;
    const receivableTotal = addMoneyStr(addMoneyStr(rentCollected, mgmtCollected), depositMoney);

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.room.create({
        data: {
          id: roomId,
          companyId: DEMO_IDS.companyAlpha,
          storeId,
          housingId,
          businessType,
          houseCode: `FY-TC-${id.slice(0, 8)}`,
          roomNumber,
          ...(businessType === 'JOINT' ? { childRoomNumber: input.label } : {}),
          pricingAmount: rentCollected,
          leaseState: 'LEASED',
          salesmanMemberId: memberId,
          butlerMemberId: memberId,
        },
      });

      await tx.contractTreaty.create({
        data: {
          id,
          companyId: DEMO_IDS.companyAlpha,
          contractNo: `HT-TC-${id.slice(0, 8)}`,
          rentType: 'TENANT_RECEIVABLE',
          businessType,
          contractType: 'PAPER_ARCHIVE',
          contractNature: 'NEW_SIGN',
          storeId,
          housingId,
          roomId,
          signStatus: 'SIGNED',
          contractStatus: input.contractStatus ?? 'ACTIVE',
          lifecycleVersion,
          propertyAddressSnapshot: '测试-勿用 示例小区A',
          houseCodeSnapshot: `FY-TC-${id.slice(0, 8)}`,
          roomNumberSnapshot: roomNumber,
          counterpartyNameSnapshot: name,
          counterpartyPhoneEncrypted: encryptPii(phone),
          counterpartyPhoneHash: hmacBlindIndex(phone),
          counterpartyPhoneMasked: maskPhone(phone),
          contractStart: new Date(`${periodStart}T00:00:00.000Z`),
          contractEnd: new Date(`${input.contractEnd ?? periodEnd}T00:00:00.000Z`),
          rentPrice,
          depositMoney,
          paymentMethodCode,
          salesmanMemberId: input.memberId ?? null,
          helperMemberId: input.memberId ?? null,
          housekeeperMemberId: input.memberId ?? null,
          creatorMemberId: input.memberId ?? null,
          internalRemark: '测试-勿用',
        },
      });

      await tx.room.update({
        where: { id: roomId },
        data: { activeContractId: id },
      });

      if (!withSeasonBill) return;

      const billId = randomUUID();
      const billItems: Array<{ level1Code: string; level2Code: string; amount: string; realAmount: string }> = [
        { level1Code: '121', level2Code: 'rent', amount: rentCollected, realAmount: rentCollected },
        { level1Code: '57', level2Code: 'tenant_mgmt', amount: mgmtCollected, realAmount: mgmtCollected },
        { level1Code: '121', level2Code: 'deposit', amount: depositMoney, realAmount: '0.00' },
      ];

      await tx.financeBill.create({
        data: {
          id: billId,
          companyId: DEMO_IDS.companyAlpha,
          billCode: `ZD-TC-${id.slice(0, 8)}`,
          storeId,
          housingId,
          roomId,
          contractId: id,
          sourceType: 'CONTRACT_CYCLE',
          tradeDirection: 'RECEIVABLE',
          counterpartyType: 'TENANT',
          counterpartyName: name,
          propertyAddressSnapshot: '测试-勿用 示例小区A',
          billTerm: '1/1期',
          billPeriodStart: new Date(`${periodStart}T00:00:00.000Z`),
          billPeriodEnd: new Date(`${periodEnd}T00:00:00.000Z`),
          tradeDate: new Date(`${periodStart}T00:00:00.000Z`),
          receivableAmount: receivableTotal,
          realAmount: addMoneyStr(rentCollected, mgmtCollected),
          debtAmount: depositMoney,
          billStatus: 'PENDING',
          isBadDebt: false,
        },
      });

      const createdItems: Array<{ id: string; level2Code: string | null; amount: Prisma.Decimal }> = [];
      for (const item of billItems) {
        const subject =
          (await tx.feeSubject.findFirst({
            where: { companyId: DEMO_IDS.companyAlpha, groupCode: item.level1Code, subjectCode: item.level2Code },
          })) ??
          (await tx.feeSubject.findFirst({
            where: { companyId: DEMO_IDS.companyAlpha, groupCode: item.level1Code },
          }));
        if (!subject) throw new Error(`测试夹具缺少费用科目 ${item.level1Code}/${item.level2Code}`);
        const itemId = randomUUID();
        await tx.financeBillItem.create({
          data: {
            id: itemId,
            companyId: DEMO_IDS.companyAlpha,
            billId,
            billItemCode: `ZDMX-TC-${randomUUID().slice(0, 8).toUpperCase()}`,
            feeSubjectId: subject.id,
            level1Code: item.level1Code,
            level2Code: item.level2Code,
            tradeDirection: 'RECEIVABLE',
            itemTradeDate: new Date(`${periodStart}T00:00:00.000Z`),
            amount: item.amount,
            realAmount: item.realAmount,
            costBearingParty: 'TENANT',
          },
        });
        createdItems.push({ id: itemId, level2Code: item.level2Code, amount: new Prisma.Decimal(item.amount) });
      }

      if (lifecycleVersion === 2) {
        const flowId = randomUUID();
        flowIds.push(flowId);
        await tx.financeFlowRecord.create({
          data: {
            id: flowId,
            companyId: DEMO_IDS.companyAlpha,
            serialNumber: `LS-TC-${id.slice(0, 8)}`,
            walletId: DEMO_IDS.walletAlpha,
            storeId,
            tradeDirection: 'RECEIVABLE',
        paymentMethodCode: 'cash',
        tradeAmount: receivableTotal,
            auditStatus: 'APPROVED',
            reviewStatus: 'APPROVED',
            ledgerStatus: 'SPLIT_SUCCESS',
            transactionAt: new Date(`${periodStart}T12:00:00.000Z`),
          },
        });
        for (const row of createdItems) {
          if (new Prisma.Decimal(row.amount).lte(0)) continue;
          await tx.financeFlowAllocation.create({
            data: {
              companyId: DEMO_IDS.companyAlpha,
              flowId,
              billId,
              billItemId: row.id,
              allocatedAmount: toMoneyStr(row.amount),
            },
          });
        }
        const depositItem = createdItems.find((r) => r.level2Code === 'deposit');
        if (depositItem) {
          await tx.financeBillItem.update({
            where: { id: depositItem.id },
            data: { realAmount: depositMoney },
          });
          await tx.financeBill.update({
            where: { id: billId },
            data: { realAmount: receivableTotal, debtAmount: '0.00' },
          });
        }
      }
    });

    contractIds.push(id);
    roomIds.push(roomId);
    return { id, version: 1, name, housingId, roomId, storeId };
  }

  function addMoneyStr(a: string, b: string): string {
    return toMoneyStr(new Prisma.Decimal(a).plus(b));
  }

  function tenantPreviewUrl(contractId: string, query: Record<string, string>) {
    const params = new URLSearchParams(query);
    return `/api/v1/contracts/${contractId}/checkout-preview?${params.toString()}`;
  }

  function withPrepaidElectricity(query: Record<string, string> = {}): Record<string, string> {
    return {
      ...query,
      prepaidElectricityQuantity: query.prepaidElectricityQuantity ?? '80.00',
      prepaidElectricityUnitPrice: query.prepaidElectricityUnitPrice ?? '0.60',
    };
  }

  async function tenantPreviewHttp(
    contractId: string,
    token: string,
    query: Record<string, string> = {},
  ): Promise<ApiResult> {
    const q = { actualCheckoutDate: CHECKOUT_DATE, ...query };
    return req('GET', tenantPreviewUrl(contractId, q), { token });
  }

  async function tenantPreview(
    contractId: string,
    token: string,
    query: Record<string, string> = {},
  ): Promise<ApiResult> {
    return tenantPreviewHttp(contractId, token, query);
  }

  async function tenantCheckout(
    contractId: string,
    token: string,
    version: number,
    body: Record<string, unknown> = {},
  ): Promise<ApiResult> {
    const actualCheckoutDate = (body.actualCheckoutDate as string | undefined) ?? CHECKOUT_DATE;
    const prepaidElectricity =
      (body.prepaidElectricity as { quantity: string; unitPrice: string } | undefined) ?? {
        quantity: '80.00',
        unitPrice: '0.60',
      };
    return req('POST', `/api/v1/contracts/${contractId}/checkout`, {
      token,
      body: {
        checkoutTypeCode: 'normal_expire',
        version,
        ...body,
        actualCheckoutDate,
        prepaidElectricity,
      },
    });
  }

  async function settlementBills(contractId: string) {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      return tx.financeBill.findMany({
        where: { contractId, sourceType: 'CHECKOUT_SETTLEMENT', deletedAt: null },
        include: { items: true },
        orderBy: { createdAt: 'asc' },
      });
    });
  }

  async function switchContext(
    token: string,
    body: { mode: 'STORE'; storeId: string } | { mode: 'CITY'; cityId: string } | { mode: 'COMPANY' },
  ): Promise<ApiResult> {
    return req('PUT', '/api/v1/auth/work-context', { token, body });
  }

  function expectV2Display(preview: PreviewData, displayTotal: string) {
    expect(preview.settlement?.settlementDisplayTotal).toBe(displayTotal);
  }

  type SettlementItemExpect = {
    level1Code: string | null;
    level2Code: string | null;
    tradeDirection: 'PAYABLE' | 'RECEIVABLE';
    amount: string;
  };

  function sortSettlementItems(items: SettlementItemExpect[]): SettlementItemExpect[] {
    return [...items].sort((a, b) =>
      `${a.level1Code ?? ''}\0${a.level2Code ?? ''}\0${a.tradeDirection}\0${a.amount}`.localeCompare(
        `${b.level1Code ?? ''}\0${b.level2Code ?? ''}\0${b.tradeDirection}\0${b.amount}`,
      ),
    );
  }

  async function expectCheckoutSettlementBill(
    contractId: string,
    expected: {
      direction: 'PAYABLE' | 'RECEIVABLE';
      amount: string;
      lines: SettlementItemExpect[];
      billStatus?: string;
    },
  ) {
    const bills = await settlementBills(contractId);
    expect(bills).toHaveLength(1);
    const bill = bills[0]!;
    expect(bill.tradeDirection).toBe(expected.direction);
    expect(toMoneyStr(bill.receivableAmount)).toBe(expected.amount);
    expect(toMoneyStr(bill.debtAmount)).toBe(expected.amount);
    expect(bill.items).toHaveLength(expected.lines.length);
    const actual = sortSettlementItems(
      bill.items.map((item) => ({
        level1Code: item.level1Code,
        level2Code: item.level2Code,
        tradeDirection: item.tradeDirection as 'PAYABLE' | 'RECEIVABLE',
        amount: toMoneyStr(item.amount),
      })),
    );
    expect(actual).toEqual(sortSettlementItems(expected.lines));
    expect(bill.billStatus).toBe(expected.billStatus ?? 'PENDING');
  }

  const CHECKOUT_SETTLEMENT_LINES_CASE1: SettlementItemExpect[] = [
    { level1Code: '121', level2Code: 'deposit', tradeDirection: 'PAYABLE', amount: '600.00' },
    { level1Code: '121', level2Code: 'rent', tradeDirection: 'PAYABLE', amount: '1483.70' },
    { level1Code: '57', level2Code: 'tenant_mgmt', tradeDirection: 'PAYABLE', amount: '158.26' },
    { level1Code: '104', level2Code: 'electricity_fee', tradeDirection: 'PAYABLE', amount: '48.00' },
  ];

  const CHECKOUT_SETTLEMENT_LINES_CASE2: SettlementItemExpect[] = [
    ...CHECKOUT_SETTLEMENT_LINES_CASE1,
    { level1Code: '121', level2Code: 'late_fee', tradeDirection: 'RECEIVABLE', amount: '600.00' },
  ];

  const CHECKOUT_SETTLEMENT_LINES_CASE3: SettlementItemExpect[] = [
    ...CHECKOUT_SETTLEMENT_LINES_CASE2,
    { level1Code: '121', level2Code: 'deposit', tradeDirection: 'RECEIVABLE', amount: '200.00' },
  ];

  const CHECKOUT_SETTLEMENT_LINES_CASE4: SettlementItemExpect[] = [
    { level1Code: '121', level2Code: 'deposit', tradeDirection: 'PAYABLE', amount: '600.00' },
    { level1Code: '104', level2Code: 'electricity_fee', tradeDirection: 'PAYABLE', amount: '48.00' },
  ];

  const CHECKOUT_SETTLEMENT_LINES_CASE5: SettlementItemExpect[] = [
    { level1Code: '121', level2Code: 'deposit', tradeDirection: 'PAYABLE', amount: '600.00' },
    { level1Code: '121', level2Code: 'late_fee', tradeDirection: 'RECEIVABLE', amount: '1000.00' },
  ];

  async function setTenantCheckoutGate(open: boolean) {
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const existing = await tx.businessRuleConfig.findUnique({ where: gateWhere });
      const base =
        existing?.rulePayload && typeof existing.rulePayload === 'object' && !Array.isArray(existing.rulePayload)
          ? { ...(existing.rulePayload as Record<string, unknown>) }
          : {};
      if (existing) {
        await tx.businessRuleConfig.update({
          where: gateWhere,
          data: { rulePayload: { ...base, tenantCheckout: open } as Prisma.InputJsonValue },
        });
        return;
      }
      await tx.businessRuleConfig.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          scopeType: 'COMPANY',
          scopeId: DEMO_IDS.companyAlpha,
          ruleDomain: 'AUDIT_GATE',
          ruleKey: 'contract_gates',
          rulePayload: { tenantCheckout: open },
        },
      });
    });
  }

  async function restoreTenantCheckoutGate() {
    if (originalGateExisted && originalGatePayload) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.businessRuleConfig.update({
          where: gateWhere,
          data: { rulePayload: originalGatePayload as Prisma.InputJsonValue },
        });
      });
      return;
    }
    // 种子无审批开关配置：删除 beforeAll 为关门新建的行，等同默认关。
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.businessRuleConfig.deleteMany({
        where: {
          companyId: DEMO_IDS.companyAlpha,
          scopeType: 'COMPANY',
          scopeId: DEMO_IDS.companyAlpha,
          ruleDomain: 'AUDIT_GATE',
          ruleKey: 'contract_gates',
        },
      });
    });
  }

  async function approveTenantCheckout(contractId: string) {
    const approval = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      return tx.approvalInstance.findFirst({
        where: { bizEntityId: contractId, bizScene: 'TENANT_CHECKOUT', auditStatus: 'PENDING' },
        orderBy: { submittedAt: 'desc' },
      });
    });
    expect(approval).toMatchObject({ auditStatus: 'PENDING', bizScene: 'TENANT_CHECKOUT' });
    const approvalId = approval!.id;
    const detail = await req('GET', `/api/v1/approvals/${approvalId}`, { token: adminToken });
    expect(detail.status).toBe(200);
    const decision = await req('POST', `/api/v1/approvals/${approvalId}/decision`, {
      token: adminToken,
      body: { decision: 'APPROVE', version: (detail.json as { data: { version: number } }).data.version },
    });
    expect(decision.status).toBe(200);
  }

  async function settleCheckoutBill(
    contractId: string,
    tradeAmount: string,
  ): Promise<{ billId: string; flowId: string; flowVersion: number }> {
    const bills = await settlementBills(contractId);
    expect(bills).toHaveLength(1);
    const bill = bills[0]!;
    const settle = await req('POST', `/api/v1/finance/bills/${bill.id}/settle`, {
      token: adminToken,
      headers: { 'Idempotency-Key': `tenant-checkout-settle-${randomUUID()}` },
      body: {
        paymentMethodCode: 'cash',
        tradeAmount,
        transactionAt: new Date().toISOString(),
        evidencePictureUrls: [],
        version: bill.version,
      },
    });
    expect(settle.status, JSON.stringify(settle.json)).toBe(200);
    const flow = (settle.json as { data: { id: string; version: number } }).data;
    return { billId: bill.id, flowId: flow.id, flowVersion: flow.version };
  }

  async function assertBillFinanceInvariants(billId: string) {
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const bill = await tx.financeBill.findUniqueOrThrow({
        where: { id: billId },
        include: { items: true },
      });
      const allocs = await tx.financeFlowAllocation.findMany({ where: { billId } });
      const flowIds = [...new Set(allocs.map((a) => a.flowId))];
      const flows = await tx.financeFlowRecord.findMany({ where: { id: { in: flowIds } } });
      const activeFlowIds = new Set(flows.filter((f) => !f.isReversed).map((f) => f.id));
      for (const item of bill.items) {
        const sum = allocs
          .filter((a) => a.billItemId === item.id && activeFlowIds.has(a.flowId))
          .reduce((acc, a) => acc.plus(a.allocatedAmount), new Prisma.Decimal(0));
        expect(toMoneyStr(sum)).toBe(toMoneyStr(item.realAmount));
      }
      for (const flow of flows.filter((f) => !f.isReversed)) {
        const flowAllocs = allocs.filter((a) => a.flowId === flow.id);
        const billItems = await tx.financeBillItem.findMany({
          where: { id: { in: flowAllocs.map((a) => a.billItemId) } },
        });
        const itemDir = new Map(billItems.map((it) => [it.id, it.tradeDirection]));
        let primarySum = new Prisma.Decimal(0);
        let offsetSum = new Prisma.Decimal(0);
        for (const alloc of flowAllocs) {
          const dir = itemDir.get(alloc.billItemId);
          if (dir === bill.tradeDirection) primarySum = primarySum.plus(alloc.allocatedAmount);
          else offsetSum = offsetSum.plus(alloc.allocatedAmount);
        }
        const net = primarySum.minus(offsetSum);
        expect(toMoneyStr(net)).toBe(toMoneyStr(flow.tradeAmount));
      }
    });
  }

  function sumSignedItemDetails(
    itemDetails: Array<{ allocatedAmount: string }>,
    tradeAmount: string,
  ) {
    const sum = itemDetails.reduce((acc, row) => acc.plus(row.allocatedAmount), new Prisma.Decimal(0));
    expect(toMoneyStr(sum)).toBe(tradeAmount);
  }

  async function reloadCheckoutBill(billId: string) {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      return tx.financeBill.findUniqueOrThrow({
        where: { id: billId },
        include: { items: true },
      });
    });
  }

  async function vacantExchangeRoom() {
    const housingId = await insertHousing(DEMO_IDS.memberAlphaAdmin);
    const room = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.room.create({ data: {
      companyId: DEMO_IDS.companyAlpha, storeId: DEMO_IDS.storePudong, housingId, businessType: 'WHOLE',
      houseCode: `测试-勿用-${randomUUID().slice(0, 8)}`, roomNumber: '测试-勿用-321', leaseState: 'VACANT',
      pricingAmount: '3000.00',
    } }));
    roomIds.push(room.id);
    return { housingId, roomId: room.id };
  }

  async function cash(bill: { id: string; version: number }, amount: string) {
    const res = await req('POST', `/api/v1/finance/bills/${bill.id}/settle`, { token: adminToken,
      headers: { 'idempotency-key': `321-${randomUUID()}` }, body: { version: bill.version, paymentMethodCode: 'cash',
        tradeAmount: amount, transactionAt: new Date().toISOString(), evidencePictureUrls: [] } });
    if (res.status === 200) flowIds.push(previewOf(res).id!);
    return res;
  }

  async function carriedCheckout(newDeposit: string, received: string, exchangeDate = CHECKOUT_DATE, newRentPrice = '0.00') {
    const source = await vacantExchangeRoom();
    const target = await vacantExchangeRoom();
    const result = await req('POST', '/api/v1/contracts/register-tenant', { token: adminToken, body: {
      ...source, businessType: 'WHOLE', tenantNature: 'PERSONAL', name: '测试-勿用 承接', phone: nextPhone(),
      leaseStarttime: CHECKOUT_DATE, leaseEndtime: SEASON_END, leasePrice: '3000.00', depositMoney: '3000.00',
      paymentMethod: 1, applyEarnestDeduction: false,
    } });
    expect(result.status, JSON.stringify(result.json.error)).toBe(201);
    const parent = previewOf(result).id!;
    contractIds.push(parent);
    const deposit = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.financeBill.findFirstOrThrow({
      where: { contractId: parent, billTerm: '押金' },
    }));
    expect((await cash(deposit, '3000.00')).status).toBe(200);
    if (exchangeDate === FUTURE_EXCHANGE_DATE) {
      const otherBills = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.financeBill.findMany({
        where: { contractId: parent, tradeDirection: 'RECEIVABLE', debtAmount: { gt: 0 } },
      }));
      for (const bill of otherBills) expect((await cash(bill, toMoneyStr(bill.debtAmount))).status).toBe(200);
    }
    const parentView = await req('GET', `/api/v1/contracts/${parent}`, { token: adminToken });
    const exchange = await req('POST', `/api/v1/contracts/${parent}/exchange`, { token: adminToken,
      body: { targetRoomId: target.roomId, mode: 'RE_SIGN', exchangeDate, newRentPrice,
        newDepositMoney: newDeposit, paymentMethodCode: 'monthly', version: previewOf(parentView).version } });
    expect(exchange.status, JSON.stringify(exchange.json.error)).toBe(200);
    const child = previewOf(exchange);
    const id = child.id!;
    contractIds.push(id);
    const topUp = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.financeBill.findFirst({
      where: { contractId: id, items: { some: { level2Code: 'deposit' } } },
    }));
    if (received !== '0.00') expect((await cash(topUp!, received)).status).toBe(200);
    const trial = async () => {
      const res = await tenantPreview(id, adminToken);
      expect(res.status, JSON.stringify(res.json.error)).toBe(200);
      return previewOf(res);
    };
    const submit = (p: PreviewData, edit = false) => req('POST',
      `/api/v1/contracts/${id}/checkout?previewBillLineKeys=${p.previewBillLineKeys}`, { token: adminToken, body: {
        checkoutTypeCode: 'normal_expire', actualCheckoutDate: CHECKOUT_DATE, version: child.version,
        settlementRefundLines: p.settlement!.refundLines.map(l => edit && l.key === 'deposit' ? { ...l, amount: '190.00', manuallyEdited: true } : l),
        settlementDeductLines: p.settlement!.deductLines.map(l => edit && l.key === 'unpaid_debt' ? { ...l, amount: '150.00', manuallyEdited: true } : l),
      } });
    return { id, parent, deposit, roomId: target.roomId, topUp, trial, submit };
  }

  const companyId = DEMO_IDS.companyAlpha;
  type ExchangeFixture = Awaited<ReturnType<typeof carriedCheckout>>;

  async function batchPay(billId: string, key: string) {
    const res = await req('POST', '/api/v1/finance/bills/batch-settle', { token: adminToken,
      headers: { 'idempotency-key': key }, body: { billIds: [billId], paymentMethodCode: 'cash',
        transactionAt: `${CHECKOUT_DATE}T12:00:00Z` } });
    expect(res.status, JSON.stringify(res.json.error)).toBe(200);
    const result = res.json.data as { generatedFlowIds: string[] };
    expect(result.generatedFlowIds).toHaveLength(1);
    flowIds.push(...result.generatedFlowIds);
    return result.generatedFlowIds[0];
  }

  function checkoutLog(id: string) {
    return tenantPrisma.withTenant(companyId, tx => tx.financialAuditLog.findFirstOrThrow({
      where: { entityType: 'ContractTreaty', entityId: id, actionCode: 'CONTRACT_CHECKOUT_EXECUTED' },
    }));
  }

  // 单独建立历史确认单；终结日志从插入起就是旧格式，付款不得改写它。
  async function createLegacyConfirmation(f: ExchangeFixture) {
    await tenantPrisma.withTenant(companyId, async tx => {
      const topUp = f.topUp!;
      const item = await tx.financeBillItem.findFirstOrThrow({ where: { billId: topUp.id, level2Code: 'deposit' } });
      const receipt = await tx.financeFlowAllocation.findFirstOrThrow({ where: { billId: f.deposit.id } });
      const tradeDate = new Date(CHECKOUT_DATE);
      const settlement = await tx.financeBill.create({ data: {
        companyId, storeId: topUp.storeId, roomId: f.roomId, housingId: topUp.housingId, contractId: f.id,
        billCode: `测试-勿用-${randomUUID()}`, sourceType: 'CHECKOUT_SETTLEMENT', billTerm: '退房结算单',
        tradeDirection: 'PAYABLE', counterpartyType: 'TENANT', counterpartyName: topUp.counterpartyName,
        tradeDate, receivableAmount: '3000.00', realAmount: '0.00', debtAmount: '3000.00',
      } });
      await tx.financeBillItem.create({ data: { companyId, billId: settlement.id,
        billItemCode: `测试-勿用-${randomUUID()}`, feeSubjectId: item.feeSubjectId, level1Code: '121', level2Code: 'deposit',
        tradeDirection: 'PAYABLE', amount: '3000.00', itemTradeDate: tradeDate, costBearingParty: 'COMPANY' } });
      await tx.financeBill.update({ where: { id: topUp.id, billStatus: 'PENDING' },
        data: { billStatus: 'CANCELLED', version: { increment: 1 } } });
      await tx.contractTreaty.update({ where: { id: f.id }, data: { checkoutAt: tradeDate, contractStatus: 'SETTLED_CLOSED',
        checkoutTypeCode: 'normal_expire', version: { increment: 1 } } });
      await tx.financialAuditLog.create({ data: { companyId, entityType: 'ContractTreaty',
        entityId: f.id, actionCode: 'CONTRACT_CHECKOUT_EXECUTED', actorMemberId: DEMO_IDS.memberAlphaAdmin,
        afterState: { exchangeConfirmation: { billId: settlement.id, direction: 'PAYABLE', amount: '3000.00',
          consumedSources: [
            { billId: f.deposit.id, contractId: f.parent, itemId: receipt.billItemId, amount: '3000.00',
              receipts: [{ id: receipt.id, flowId: receipt.flowId, amount: '3000.00' }] },
            { billId: topUp.id, contractId: f.id, itemId: item.id, amount: '500.00', receipts: [] },
          ], topUps: [{ itemId: item.id, carried: '0.00', remaining: '500.00' }], transfers: [] } } } });
    });
  }

  async function futureCheckout(approval = false, legacy = false) {
    const f = await carriedCheckout('3500.00', '0.00', FUTURE_EXCHANGE_DATE);
    const p = await f.trial();
    expect(p).toMatchObject({ depositHeld: '3000.00', unpaidBillsTotal: '0.00', netRefundOrCollect: '3000.00' });
    if (legacy) await createLegacyConfirmation(f);
    else {
      expect((await f.submit(p)).status).toBe(200);
      if (approval) await approveTenantCheckout(f.id);
    }
    const [bill] = await settlementBills(f.id);
    expect([bill.tradeDirection, ...[bill.receivableAmount, bill.realAmount, bill.debtAmount].map(toMoneyStr)])
      .toEqual(['PAYABLE', '3000.00', '0.00', '3000.00']);
    return { f, bill };
  }

  it.each(['单笔', '批量'])('未来正租金与升押补差同单未收：直接确认后%s付清原结算单', async mode => {
    await setTenantCheckoutGate(false);
    try {
      const f = await carriedCheckout('3500.00', '0.00', FUTURE_EXCHANGE_DATE, '3600.00');
      const first = await reloadCheckoutBill(f.topUp!.id);
      expect(first).toMatchObject({ contractId: f.id, sourceType: 'CONTRACT_CYCLE', billStatus: 'PENDING', version: 1,
        billPeriodStart: new Date(FUTURE_EXCHANGE_DATE) });
      expect([first.receivableAmount, first.realAmount, first.debtAmount].map(toMoneyStr)).toEqual(['4100.00', '0.00', '4100.00']);
      expect(first.items.map(i => [i.level2Code, toMoneyStr(i.amount), toMoneyStr(i.realAmount)]).sort()).toEqual([
        ['deposit', '500.00', '0.00'], ['rent', '3600.00', '0.00'],
      ]);
      const topUp = first.items.find(i => i.level2Code === 'deposit')!;
      const originalReceipts = () => tenantPrisma.withTenant(companyId, tx => tx.financeFlowAllocation.findMany({
        where: { billId: f.deposit.id }, include: { flow: true },
      }));
      const receipts = await originalReceipts();
      expect(receipts.map(r => [r.flow.tradeDirection, r.flow.isReversed, toMoneyStr(r.allocatedAmount)]))
        .toEqual([['RECEIVABLE', false, '3000.00']]);

      const trial = await f.trial();
      expect(trial).toMatchObject({ depositHeld: '3000.00', unpaidBillsTotal: '0.00', netRefundOrCollect: '3000.00',
        settlement: { refundLines: [{ key: 'deposit', amount: '3000.00' }], deductLines: [] } });
      const confirmed = await f.submit(trial);
      expect(confirmed.status, JSON.stringify(confirmed.json.error)).toBe(200);
      expect(previewOf(confirmed)).toMatchObject({ id: f.id, contractStatus: 'SETTLED_CLOSED' });
      const cancelled = await reloadCheckoutBill(first.id);
      expect(cancelled).toMatchObject({ billStatus: 'CANCELLED', version: 2 });
      const bills = await settlementBills(f.id);
      expect(bills).toHaveLength(1);
      const [bill] = bills;
      expect([bill.tradeDirection, ...[bill.receivableAmount, bill.realAmount, bill.debtAmount].map(toMoneyStr)])
        .toEqual(['PAYABLE', '3000.00', '0.00', '3000.00']);
      expect((await checkoutLog(f.id)).afterState).toMatchObject({ exchangeConfirmation: {
        billId: bill.id, amount: '3000.00', transfers: [],
        topUps: [{ itemId: topUp.id, carried: '0.00', remaining: '0.00', cancellation: {
          billId: first.id, billCode: first.billCode, itemId: topUp.id, from: 'PENDING', to: 'CANCELLED', version: 2,
        } }],
      } });

      if (mode === '单笔') {
        const paid = await cash(bill, '3000.00');
        expect(paid.status, JSON.stringify(paid.json.error)).toBe(200);
      } else {
        await batchPay(bill.id, randomUUID());
      }
      const final = await settlementBills(f.id);
      expect(final.map(b => [b.id, b.billStatus, ...[b.receivableAmount, b.realAmount, b.debtAmount].map(toMoneyStr)]))
        .toEqual([[bill.id, 'SETTLED', '3000.00', '3000.00', '0.00']]);
      const allocations = await tenantPrisma.withTenant(companyId, tx => tx.financeFlowAllocation.findMany({
        where: { OR: [{ bill: { contractId: f.id } }, { billItemId: { in: first.items.map(i => i.id) } }] },
        include: { flow: true, billItem: true },
      }));
      expect(allocations.map(a => [a.billId, a.billItem.level2Code, a.flow.tradeDirection, a.flow.isReversed,
        toMoneyStr(a.flow.tradeAmount), toMoneyStr(a.allocatedAmount)]))
        .toEqual([[bill.id, 'deposit', 'PAYABLE', false, '3000.00', '3000.00']]);
      expect(await originalReceipts()).toEqual(receipts);
    } finally { await restoreTenantCheckoutGate(); }
  });

  it.each(['直接确认后单笔付清', '审批通过后批量付清', '同单先付400再批量付2600', '旧格式原单付清'])(
    '未来补差未收：%s', async mode => {
      const approval = mode === '审批通过后批量付清';
      const legacy = mode === '旧格式原单付清';
      await setTenantCheckoutGate(approval);
      try {
        const { f, bill } = await futureCheckout(approval, legacy);
        const audit = await checkoutLog(f.id);
        const originalReceipt = () => tenantPrisma.withTenant(companyId, tx => tx.financeFlowAllocation.findMany({
          where: { billId: f.deposit.id }, include: { flow: true },
        }));
        const receipts = await originalReceipt();
        expect(receipts).toHaveLength(1);
        expect(toMoneyStr(receipts[0].allocatedAmount)).toBe('3000.00');
        expect(receipts[0].flow).toMatchObject({ isReversed: false, tradeDirection: 'RECEIVABLE' });
        const countFlows = () => tenantPrisma.withTenant(companyId, tx => tx.financeFlowRecord.count());
        const before = await countFlows();
        const first = await reloadCheckoutBill(f.topUp!.id);
        const item = first.items.find(i => i.level2Code === 'deposit')!;
        expect(first.billStatus).toBe('CANCELLED');
        expect([item.amount, item.realAmount, item.arrearsCarryMoney].map(toMoneyStr)).toEqual(['500.00', '0.00', '0.00']);
        const payments = new Map<string, string>();
        const partial = mode === '同单先付400再批量付2600';
        if (!approval) {
          const amount = partial ? '400.00' : '3000.00';
          const paid = await cash(bill, amount);
          expect(paid.status, JSON.stringify(paid.json.error)).toBe(200);
          payments.set(previewOf(paid).id!, amount);
        }
        if (partial) {
          const paid = await reloadCheckoutBill(bill.id);
          expect([paid.realAmount, paid.debtAmount].map(toMoneyStr)).toEqual(['400.00', '2600.00']);
        }
        if (approval || partial) {
          const key = randomUUID();
          const id = await batchPay(bill.id, key);
          payments.set(id, partial ? '2600.00' : '3000.00');
          if (partial) expect(await batchPay(bill.id, key)).toBe(id);
        }
        const final = await reloadCheckoutBill(bill.id);
        expect([final.receivableAmount, final.realAmount, final.debtAmount].map(toMoneyStr)).toEqual(['3000.00', '3000.00', '0.00']);
        expect((await settlementBills(f.id)).map(b => b.id)).toEqual([bill.id]);
        await assertBillFinanceInvariants(bill.id);
        expect(await originalReceipt()).toEqual(receipts);
        expect(await countFlows()).toBe(before + (partial ? 2 : 1));
        await tenantPrisma.withTenant(companyId, async tx => {
          const allocations = await tx.financeFlowAllocation.findMany({ where: { billId: bill.id }, include: { flow: true } });
          expect(allocations).toHaveLength(partial ? 2 : 1);
          expect(new Map(allocations.map(a => [a.flowId, toMoneyStr(a.allocatedAmount)]))).toEqual(payments);
          for (const { flow } of allocations) {
            expect([flow.tradeDirection, toMoneyStr(flow.tradeAmount)]).toEqual(['PAYABLE', payments.get(flow.id)]);
          }
          expect(await tx.financeFlowAllocation.count({ where: { billId: first.id } })).toBe(0);
        });
        expect(await checkoutLog(f.id)).toEqual(audit);
        expect(audit.afterState).toMatchObject({ exchangeConfirmation: { billId: bill.id, transfers: [],
          topUps: [legacy ? { itemId: item.id, carried: '0.00', remaining: '500.00' } :
            { itemId: item.id, carried: '0.00', remaining: '0.00',
              cancellation: { billId: first.id, billCode: first.billCode, itemId: item.id, from: 'PENDING', to: 'CANCELLED', version: first.version } }] } });
      } finally { await restoreTenantCheckoutGate(); }
    });

  it.each(['主押金缺分摊', '已取消补差有实收', '已取消补差有分摊', '首期回链错误', '旧单另次作废记录'])(
    '未来补差来源证据异常仍拒付：%s', async fault => {
      await setTenantCheckoutGate(false);
      try {
        const { f, bill } = await futureCheckout(false, fault === '旧单另次作废记录');
        const firstId = f.topUp!.id;
        await tenantPrisma.withTenant(companyId, async tx => {
          const item = await tx.financeBillItem.findFirstOrThrow({ where: { billId: firstId, level2Code: 'deposit' } });
          switch (fault) {
            case '主押金缺分摊':
              await tx.financeFlowAllocation.deleteMany({ where: { billId: f.deposit.id } });
              break;
            case '已取消补差有实收':
              await tx.financeBillItem.update({ where: { id: item.id }, data: { realAmount: '1.00' } });
              await tx.financeBill.update({ where: { id: firstId }, data: { realAmount: '1.00', debtAmount: { decrement: 1 } } });
              break;
            case '已取消补差有分摊': {
              const receipt = await tx.financeFlowAllocation.findFirstOrThrow({ where: { billId: f.deposit.id } });
              await tx.financeFlowAllocation.create({ data: { companyId, flowId: receipt.flowId,
                billId: firstId, billItemId: item.id, allocatedAmount: '1.00' } });
              break;
            }
            case '首期回链错误':
              await tx.contractRentStage.updateMany({ where: { contractId: f.id, payCount: 1 }, data: { generatedBillId: null } });
              break;
            case '旧单另次作废记录':
              await tx.financialAuditLog.create({ data: { companyId, entityType: 'FinanceBill', entityId: firstId,
                actionCode: 'BILL_DELETED', actorMemberId: DEMO_IDS.memberAlphaAdmin } });
          }
        });
        const count = () => tenantPrisma.withTenant(companyId, tx => tx.financeFlowRecord.count());
        const before = await count();
        const res = await cash(bill, '3000.00');
        expect(res.status).toBe(409);
        expect(res.json.error).toMatchObject({ code: 'CONFLICT', message: '押金无法承接，请转财务复核' });
        expect(await reloadCheckoutBill(bill.id)).toEqual(bill);
        expect(await count()).toBe(before);
      } finally { await restoreTenantCheckoutGate(); }
    });

  describe.each([false, true])('普通换房后退房，审批=%s', gate => {
    it.each([
      ['3000.00', '0.00', '3000.00', '0.00', '3000.00', '默认'],
      ['3500.00', '0.00', '3000.00', '500.00', '2500.00', '默认'],
      ['3500.00', '200.00', '3200.00', '300.00', '2900.00', '默认'],
      ['3500.00', '500.00', '3500.00', '0.00', '3500.00', '默认'],
      ['3500.00', '200.00', '3200.00', '300.00', '2900.00', '坏账'],
      ['3500.00', '200.00', '3200.00', '300.00', '40.00', '手改'],
    ])('新约 %s，补收 %s：押金 %s、欠款 %s、确认及实付 %s（%s）', async (face, received, held, debt, net, mode) => {
      await setTenantCheckoutGate(gate);
      try {
        const f = await carriedCheckout(face, received);
        if (mode === '坏账') {
          const bill = await reloadCheckoutBill(f.topUp!.id);
          expect((await req('PATCH', `/api/v1/finance/bills/${bill.id}`, { token: adminToken,
            body: { isBadDebt: true, version: bill.version } })).status).toBe(200);
        }
        const p = await f.trial();
        expect(p).toMatchObject({ depositHeld: held, unpaidBillsTotal: debt });
        const post = await req('POST', `/api/v1/contracts/${f.id}/checkout-preview`, { token: adminToken,
          body: { actualCheckoutDate: CHECKOUT_DATE, adjustments: [] } });
        expect(previewOf(post)).toMatchObject({ depositHeld: held, previewBillLineKeys: p.previewBillLineKeys });
        expect(previewOf(await tenantPreview(f.parent, adminToken)).depositHeld).toBe('0.00');
        expect((await f.submit(p, mode === '手改')).status).toBe(200);
        if (gate) await approveTenantCheckout(f.id);
        const [bill] = await settlementBills(f.id);
        expect([bill.tradeDirection, ...[bill.receivableAmount, bill.realAmount, bill.debtAmount].map(toMoneyStr)])
          .toEqual(['PAYABLE', net, '0.00', net]);
        const paid = await settleCheckoutBill(f.id, net);
        flowIds.push(paid.flowId);
        const final = await reloadCheckoutBill(bill.id);
        expect([final.realAmount, final.debtAmount].map(toMoneyStr)).toEqual([net, '0.00']);
        await assertBillFinanceInvariants(bill.id);
        expect((await cash(final, '0.01')).status).toBe(409);
        if (f.topUp) {
          const source = await reloadCheckoutBill(f.topUp.id);
          const line = source.items.find(i => i.level2Code === 'deposit')!;
          expect([line.amount, line.realAmount, line.arrearsCarryMoney, source.debtAmount].map(toMoneyStr))
            .toEqual(['500.00', received, mode === '手改' ? '150.00' : debt, mode === '手改' ? '150.00' : '0.00']);
          if (mode === '手改') {
            expect(toMoneyStr(source.receivableAmount)).toBe('350.00');
            expect((await cash(source, '150.00')).status).toBe(200);
            const collected = await reloadCheckoutBill(source.id);
            expect([collected.items.find(i => i.id === line.id)!.realAmount, collected.realAmount, collected.debtAmount].map(toMoneyStr))
              .toEqual(['350.00', '350.00', '0.00']);
            expect(await reloadCheckoutBill(bill.id)).toEqual(final);
          }
        }
        expect((await f.trial()).depositHeld).toBe('0.00');
        expect(await settlementBills(f.id)).toHaveLength(1);
      } finally { await restoreTenantCheckoutGate(); }
    });
  });

  it.each(['直接确认', '送审', '批准'])('两行手改后再收 100：%s 重新核试算摘要', async stage => {
    await setTenantCheckoutGate(stage !== '直接确认');
    try {
      const f = await carriedCheckout('3500.00', '200.00');
      const p = await f.trial();
      if (stage === '批准') expect((await f.submit(p, true)).status).toBe(200);
      expect((await cash(await reloadCheckoutBill(f.topUp!.id), '100.00')).status).toBe(200);
      const refused = stage === '批准' ? await decideIssue252(await issue252PendingApproval(f.id), 'APPROVE') : await f.submit(p, true);
      expect(refused.status).toBe(409);
      expect(refused.json.error).toMatchObject({ code: 'CONFLICT', message: '资金已变化，请重新试算' });
      expect(await settlementBills(f.id)).toHaveLength(0);
      const pending = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.approvalInstance.count({
        where: { bizEntityId: f.id, bizScene: 'TENANT_CHECKOUT', auditStatus: 'PENDING' },
      }));
      expect(pending).toBe(stage === '批准' ? 1 : 0);
      if (stage === '批准') {
        const rejected = await decideIssue252(await issue252PendingApproval(f.id), 'REJECT');
        expect(rejected.status).toBe(200);
        const fresh = await f.trial();
        const latest = await req('GET', `/api/v1/contracts/${f.id}`, { token: adminToken });
        expect((await req('POST', `/api/v1/contracts/${f.id}/checkout?previewBillLineKeys=${fresh.previewBillLineKeys}`, {
          token: adminToken, body: { checkoutTypeCode: 'normal_expire', actualCheckoutDate: CHECKOUT_DATE, version: previewOf(latest).version },
        })).status).toBe(200);
        await approveTenantCheckout(f.id);
        const paid = await settleCheckoutBill(f.id, '3100.00');
        flowIds.push(paid.flowId);
      }
    } finally { await restoreTenantCheckoutGate(); }
  });

  it('缺摘要不能关约；资金不变时可删除押金行，零净额仍终结退款权', async () => {
    await setTenantCheckoutGate(false);
    try {
      const f = await carriedCheckout('3000.00', '0.00');
      const p = await tenantPreview(f.id, adminToken, { prepaidElectricityQuantity: '1.00', prepaidElectricityUnitPrice: '5.00',
        checkoutNature: 'BREACH', penaltyAmount: '5.00' });
      const trial = previewOf(p);
      expect(trial.settlement!.refundLines.map(l => l.key)).toEqual(['deposit', 'prepaid_electricity']);
      const detail = await req('GET', `/api/v1/contracts/${f.id}`, { token: adminToken });
      const opts = { token: adminToken, body: { version: previewOf(detail).version, actualCheckoutDate: CHECKOUT_DATE,
        checkoutTypeCode: 'breach', checkoutNature: 'BREACH', penaltyAmount: '5.00', prepaidElectricity: { quantity: '1.00', unitPrice: '5.00' },
        settlementRefundLines: trial.settlement!.refundLines.filter(l => l.key !== 'deposit'), settlementDeductLines: trial.settlement!.deductLines } };
      const url = `/api/v1/contracts/${f.id}/checkout`;
      const missing = await req('POST', url, opts);
      expect(missing.status).toBe(409);
      expect(missing.json.error?.message).toBe('资金已变化，请重新试算');
      expect((await req('POST', `${url}?previewBillLineKeys=${trial.previewBillLineKeys}`, opts)).status).toBe(200);
      expect(await settlementBills(f.id)).toEqual([]);
      expect((await f.trial()).depositHeld).toBe('0.00');
      const log = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.financialAuditLog.findFirstOrThrow({
        where: { entityId: f.id, actionCode: 'CONTRACT_CHECKOUT_EXECUTED' },
      }));
      expect(log.afterState).toMatchObject({ exchangeConfirmation: { billId: null, direction: 'NONE', amount: '0.00' } });
    } finally { await restoreTenantCheckoutGate(); }
  });

  it.each(['无关支出', '直接确认', '批准', '付款'])('财务支出与本案的关联：%s', async stage => {
    const unrelated = stage === '无关支出';
    const companyId = DEMO_IDS.companyAlpha;
    const ids: { billIds: string[]; flowIds: string[] } = { billIds: [], flowIds: [] };
    async function expense(roomId?: string) {
      const subjects = await req('GET', '/api/v1/finance/fee-subjects', { token: adminToken });
      const deposit = await tenantPrisma.withTenant(companyId, tx => tx.feeSubject.findFirstOrThrow({
        where: { groupCode: '121', subjectCode: 'deposit' },
      }));
      const feeSubjectId = unrelated ? (subjects.json.data as unknown as { id: string }[])[0].id : deposit.id;
      const res = await req('POST', unrelated ? '/api/v1/finance/ledger-entries' : `/api/v1/rooms/${roomId}/quick-accounting`,
        { token: adminToken, body: { settled: true, generateFlow: true, storeId: unrelated ? DEMO_IDS.storeXuhui : DEMO_IDS.storePudong,
          businessType: 'WHOLE', counterpartyType: unrelated ? 'OTHER' : 'TENANT',
          propertyAddress: '测试-勿用 地址', counterpartyName: '测试-勿用 经办', tradeDate: CHECKOUT_DATE, paymentMethodCode: 'cash',
          rows: [{ direction: 'PAYABLE', feeSubjectId, ...(unrelated ? { detailGroup: '公司其他收支' } : {}),
            receivableAmount: '1000.00', realAmount: '1000.00' }] } });
      expect(res.status, JSON.stringify(res.json.error)).toBe(201);
      Object.assign(ids, res.json.data);
      expect(ids.billIds).toHaveLength(1);
      expect(ids.flowIds).toHaveLength(1);
    }
    await setTenantCheckoutGate(stage === '批准');
    try {
      if (unrelated) await expense();
      const f = await carriedCheckout(unrelated ? '3000.00' : '3500.00', unrelated ? '0.00' : '500.00');
      if (unrelated) {
        const log = await tenantPrisma.withTenant(companyId, tx => tx.financialAuditLog.findFirstOrThrow({
          where: { entityId: f.id, actionCode: 'CONTRACT_ROOM_EXCHANGED' },
        }));
        expect(log.afterState).toMatchObject({ exchangeDeposit: { hasUnlinkedExpenseForReview: true } });
      }
      const p = await f.trial();
      if (stage === '直接确认') await expense(f.roomId);
      const confirm = await f.submit(p);
      if (stage === '直接确认') expect(confirm.status).toBe(409);
      else {
        expect(confirm.status).toBe(200);
        if (!unrelated) await expense(f.roomId);
        if (stage === '批准') expect((await decideIssue252(await issue252PendingApproval(f.id), 'APPROVE')).status).toBe(409);
        else {
          const [b] = await settlementBills(f.id);
          if (unrelated) {
            expect(toMoneyStr(b.receivableAmount)).toBe('3000.00');
            expect((await cash(b, '3000.00')).status).toBe(200);
            const paid = await reloadCheckoutBill(b.id);
            expect([paid.billCode, toMoneyStr(paid.realAmount), toMoneyStr(paid.debtAmount)]).toEqual([b.billCode, '3000.00', '0.00']);
            expect((await cash(paid, '1.00')).status).toBe(409);
          } else {
            expect((await cash(b, '1.00')).status).toBe(409);
            expect(await reloadCheckoutBill(b.id)).toEqual(b);
          }
        }
      }
      if (stage === '批准' || stage === '直接确认') expect(await settlementBills(f.id)).toEqual([]);
    } finally {
      await tenantPrisma.withTenant(companyId, async tx => {
        const billId = { in: ids.billIds };
        await tx.financeFlowAllocation.deleteMany({ where: { companyId, billId } });
        await tx.financeFlowRecord.deleteMany({ where: { companyId, id: { in: ids.flowIds } } });
        await tx.financeBillItem.deleteMany({ where: { companyId, billId } });
        await tx.financeBill.deleteMany({ where: { companyId, id: billId } });
        expect(await tx.financeFlowAllocation.count({ where: { companyId, billId } })).toBe(0);
        expect(await tx.financeBillItem.count({ where: { companyId, billId } })).toBe(0);
        expect(await tx.financeBill.count({ where: { companyId, id: billId } })).toBe(0);
        expect(await tx.financeFlowRecord.count({ where: { companyId, id: { in: ids.flowIds } } })).toBe(0);
      });
      await restoreTenantCheckoutGate();
    }
  });

  it('确认应付 3000 后不可改为 4000 或作废；已付 400 只可再付 2600', async () => {
    await setTenantCheckoutGate(false);
    const companyId = DEMO_IDS.companyAlpha;
    const policy = await tenantPrisma.withTenant(companyId, tx => tx.businessRuleConfig.create({ data: {
      companyId, scopeType: 'COMPANY', scopeId: companyId, ruleDomain: 'FINANCE_POLICY', ruleKey: `测试-勿用-${randomUUID()}`,
      rulePayload: { noUpdateMoney: false, directDeleteFinance: true },
    } }));
    try {
      const f = await carriedCheckout('6000.00', '3000.00');
      const p = await f.trial();
      const deposit = p.settlement!.refundLines.find(l => l.key === 'deposit')!;
      deposit.amount = '3000.00';
      deposit.manuallyEdited = true;
      expect((await f.submit(p)).status).toBe(200);
      const [bill] = await settlementBills(f.id);
      const url = `/api/v1/finance/bills/${bill.id}`;
      expect(toMoneyStr(bill.receivableAmount)).toBe('3000.00');
      expect((await req('PATCH', url, { token: adminToken, body: { receivableAmount: '4000.00', version: bill.version } })).status).toBe(409);
      expect((await req('DELETE', url, { token: adminToken, body: { reason: '测试-勿用 作废', version: bill.version } })).status).toBe(409);
      expect(await reloadCheckoutBill(bill.id)).toEqual(bill);
      expect((await cash(bill, '400.00')).status).toBe(200);
      const partial = await reloadCheckoutBill(bill.id);
      expect([partial.realAmount, partial.debtAmount].map(toMoneyStr)).toEqual(['400.00', '2600.00']);
      expect((await cash(partial, '2600.01')).status).toBe(400);
      const batched = await req('POST', '/api/v1/finance/bills/batch-settle', { token: adminToken,
        headers: { 'idempotency-key': `321-${randomUUID()}` }, body: { billIds: [bill.id], paymentMethodCode: 'cash',
          transactionAt: new Date().toISOString() } });
      expect(batched.status).toBe(200);
      const [secondPayment] = (batched.json.data as { generatedFlowIds: string[] }).generatedFlowIds;
      flowIds.push(secondPayment);
      const final = await reloadCheckoutBill(bill.id);
      expect([final.realAmount, final.debtAmount].map(toMoneyStr)).toEqual(['3000.00', '0.00']);
      await assertBillFinanceInvariants(bill.id);
      const reverse = await req('POST', `/api/v1/finance/flows/${secondPayment}/reverse`, { token: adminToken,
        headers: { 'idempotency-key': `321-${randomUUID()}` }, body: { version: 1, reverseReason: '测试-勿用 仅账面冲正' } });
      expect(reverse.status).toBe(200);
      flowIds.push(previewOf(reverse).id!);
      const reopened = await reloadCheckoutBill(bill.id);
      expect([reopened.realAmount, reopened.debtAmount].map(toMoneyStr)).toEqual(['400.00', '2600.00']);
      const count = () => tenantPrisma.withTenant(companyId, tx => tx.financeFlowRecord.count());
      const before = await count();
      expect((await cash(reopened, '2600.00')).status).toBe(409);
      expect((await req('POST', '/api/v1/finance/bills/batch-settle', { token: adminToken,
        headers: { 'idempotency-key': `321-${randomUUID()}` }, body: { billIds: [bill.id], paymentMethodCode: 'cash',
          transactionAt: new Date().toISOString() } })).status).toBe(409);
      expect(await count()).toBe(before);
      expect(await reloadCheckoutBill(bill.id)).toEqual(reopened);
    } finally {
      await tenantPrisma.withTenant(companyId, tx => tx.businessRuleConfig.delete({ where: { id: policy.id } }));
      await restoreTenantCheckoutGate();
    }
  });

  async function ensureTenantCheckoutGateClosed() {
    const existing = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      return tx.businessRuleConfig.findUnique({ where: gateWhere });
    });
    const base =
      existing?.rulePayload && typeof existing.rulePayload === 'object' && !Array.isArray(existing.rulePayload)
        ? { ...(existing.rulePayload as Record<string, unknown>) }
        : {};
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      if (existing) {
        await tx.businessRuleConfig.update({
          where: gateWhere,
          data: { rulePayload: { ...base, tenantCheckout: false } as Prisma.InputJsonValue },
        });
        return;
      }
      await tx.businessRuleConfig.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          scopeType: 'COMPANY',
          scopeId: DEMO_IDS.companyAlpha,
          ruleDomain: 'AUDIT_GATE',
          ruleKey: 'contract_gates',
          rulePayload: { tenantCheckout: false },
        },
      });
    });
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    tenantPrisma = app.get(TenantPrismaService);

    const adminLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: DEMO_ADMIN_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(adminLogin.status).toBe(200);
    adminToken = previewOf(adminLogin).tokens?.accessToken as string;
    await switchContext(adminToken, { mode: 'COMPANY' });

    const betaLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: DEMO_ADMIN_PASSWORD, companyId: DEMO_IDS.companyBeta },
    });
    expect(betaLogin.status).toBe(200);
    betaToken = previewOf(betaLogin).tokens?.accessToken as string;

    const gate = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      return tx.businessRuleConfig.findUnique({ where: gateWhere });
    });
    originalGateExisted = Boolean(gate);
    originalGatePayload = gate?.rulePayload ?? null;
    await ensureTenantCheckoutGateClosed();

    const checkoutCodes = [
      AUTH_CODES.CONTRACT_TREATY_CHECKOUT,
      AUTH_CODES.FINANCE_BILL_VIEW,
      AUTH_CODES.FINANCE_BILL_SETTLE,
    ];
    financeToken = (
      await createStaff({
        code: 'R2',
        dataRange: 'COMPANY',
        authCodes: checkoutCodes,
        money: 'all',
        storeId: DEMO_IDS.storePudong,
        departmentId: DEMO_IDS.deptAlphaFinance,
        displayName: '测试-勿用 财务',
      })
    ).token;
    managerToken = (
      await createStaff({
        code: 'R3',
        dataRange: 'STORE',
        authCodes: checkoutCodes,
        money: 'all',
        storeId: DEMO_IDS.storePudong,
        departmentId: DEMO_IDS.deptAlphaPudong,
        displayName: '测试-勿用 店长',
      })
    ).token;
    const salesman = await createStaff({
      code: 'R4',
      dataRange: 'SELF',
      authCodes: [AUTH_CODES.CONTRACT_TREATY_CHECKOUT],
      money: 'tenant-only',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 业务员',
    });
    salesmanToken = salesman.token;
    salesmanMemberId = salesman.memberId;
    readOnlyToken = (
      await createStaff({
        code: 'R6',
        dataRange: 'STORE',
        authCodes: [AUTH_CODES.CONTRACT_TREATY_VIEW, AUTH_CODES.CONTRACT_TREATY_CHECKOUT],
        money: 'none',
        storeId: DEMO_IDS.storePudong,
        departmentId: DEMO_IDS.deptAlphaPudong,
        displayName: '测试-勿用 只读',
        fieldMaskingConfig: {
          viewTenantsName: false,
          viewTenantsPhone: false,
          viewIdCard: false,
          viewIdAddress: false,
          viewCohabit: true,
          viewAccountNumber: false,
          viewTransferBank: false,
          viewTransferAccounts: false,
        },
        coreTenantFields: { tenantAddress: false, idNumber: false },
      })
    ).token;
    asymmetricToken = (
      await createStaff({
        code: 'ASY',
        dataRange: 'STORE',
        authCodes: [AUTH_CODES.CONTRACT_TREATY_CHECKOUT],
        money: 'tenant-only',
        storeId: DEMO_IDS.storePudong,
        departmentId: DEMO_IDS.deptAlphaPudong,
        displayName: '测试-勿用 不对称',
      })
    ).token;
    noCheckoutToken = (
      await createStaff({
        code: 'R7',
        dataRange: 'STORE',
        authCodes: [AUTH_CODES.FINANCE_BILL_VIEW],
        money: 'all',
        storeId: DEMO_IDS.storePudong,
        departmentId: DEMO_IDS.deptAlphaPudong,
        displayName: '测试-勿用 无退房',
      })
    ).token;
    otherStoreToken = (
      await createStaff({
        code: 'R8',
        dataRange: 'STORE',
        authCodes: checkoutCodes,
        money: 'all',
        storeId: DEMO_IDS.storeXuhui,
        departmentId: DEMO_IDS.deptAlphaXuhui,
        displayName: '测试-勿用 他店',
      })
    ).token;

    const pudong = await insertTenantSeasonV2Fixture({ label: '浦东共读', withSeasonBill: true });
    sharedPudongId = pudong.id;
    const xuhui = await insertTenantSeasonV2Fixture({
      label: '徐汇共读',
      storeId: DEMO_IDS.storeXuhui,
      withSeasonBill: true,
    });
    sharedXuhuiId = xuhui.id;

    const own = await insertTenantSeasonV2Fixture({
      label: '业务员本人',
      memberId: salesmanMemberId,
      withSeasonBill: true,
    });
    salesmanContractId = own.id;

    const masked = await insertTenantSeasonV2Fixture({ label: '无金额', withSeasonBill: true });
    readOnlyContractId = masked.id;

    const tenantSide = await insertTenantSeasonV2Fixture({ label: '不对称租客', withSeasonBill: true });
    asymmetricTenantId = tenantSide.id;

    const v1 = await insertTenantSeasonV2Fixture({
      label: 'v1旧版',
      lifecycleVersion: 1,
      withSeasonBill: false,
    });
    v1TenantId = v1.id;
  }, 120_000);

  afterAll(async () => {
    if (tenantPrisma) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        if (issue252OutboxIds.length > 0) {
          await tx.domainOutboxEvent.deleteMany({ where: { aggregateId: { in: issue252OutboxIds } } });
        }
        if (roomArrearsFixtures.length > 0) {
          const rooms = roomArrearsFixtures.map(({ roomId }) => roomId);
          const contracts = roomArrearsFixtures.map(({ id }) => id);
          const manualBills = await tx.financeBill.findMany({
            where: { roomId: { in: rooms }, sourceType: 'MANUAL_ENTRY' },
            select: { id: true },
          });
          const billIds = manualBills.map(({ id }) => id);
          const allocations = await tx.financeFlowAllocation.findMany({
            where: { billId: { in: billIds } },
            select: { flowId: true },
          });
          const arrearsFlowIds = [...new Set(allocations.map(({ flowId }) => flowId))];
          flowIds.push(...arrearsFlowIds);
          await tx.domainOutboxEvent.deleteMany({
            where: { aggregateId: { in: [...rooms, ...contracts, ...billIds, ...arrearsFlowIds] } },
          });
          await tx.financeFlowAllocation.deleteMany({ where: { billId: { in: billIds } } });
          await tx.financeBillItem.deleteMany({ where: { billId: { in: billIds } } });
          await tx.financeBill.deleteMany({ where: { id: { in: billIds } } });
        }
        if (roomArrearsSubjectIds.length > 0) {
          await tx.feeSubject.deleteMany({ where: { id: { in: roomArrearsSubjectIds } } });
        }
        if (contractIds.length > 0) {
          await tx.financeFlowAllocation.deleteMany({ where: { bill: { contractId: { in: contractIds } } } });
          await tx.financeBillItem.deleteMany({ where: { bill: { contractId: { in: contractIds } } } });
          await tx.financeBill.deleteMany({ where: { contractId: { in: contractIds } } });
          await tx.approvalInstance.deleteMany({ where: { bizEntityId: { in: contractIds } } });
          await tx.contractTreaty.deleteMany({ where: { id: { in: contractIds } } });
        }
        if (flowIds.length > 0) {
          await tx.financeFlowRecord.deleteMany({ where: { id: { in: flowIds } } });
        }
        if (roomIds.length > 0) {
          await tx.room.deleteMany({ where: { id: { in: roomIds } } });
        }
        if (housingIds.length > 0) {
          await tx.housing.deleteMany({ where: { id: { in: housingIds } } });
        }
        if (originalGateExisted) {
          await tx.businessRuleConfig.update({
            where: gateWhere,
            data: { rulePayload: originalGatePayload ?? {} },
          });
        } else {
          await tx.businessRuleConfig.deleteMany({
            where: {
              companyId: DEMO_IDS.companyAlpha,
              scopeType: 'COMPANY',
              scopeId: DEMO_IDS.companyAlpha,
              ruleDomain: 'AUDIT_GATE',
              ruleKey: 'contract_gates',
            },
          });
        }
      });
      for (const id of memberIds) {
        await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
          await tx.companyMember.deleteMany({ where: { id } });
        });
      }
      for (const id of userIds) {
        await tenantPrisma.runtime.userAccount.deleteMany({ where: { id } });
      }
      for (const id of positionIds) {
        await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
          await tx.positionRole.deleteMany({ where: { id } });
        });
      }
    }
    await app?.close();
  });

  async function roomArrearsBody(
    room: { storeId: string; housingId: string; roomId: string },
    tradeDate?: string,
  ) {
    const subject = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.feeSubject.findFirstOrThrow({ where: { groupCode: '122', subjectCode: 'other_misc' } }),
    );
    return {
      storeId: room.storeId,
      housingId: room.housingId,
      roomId: room.roomId,
      ...(tradeDate === undefined ? {} : { tradeDate }),
      items: [{
        feeSubjectId: subject.id, amount: '50.00',
        ...(tradeDate === undefined ? {} : { itemTradeDate: tradeDate }),
        costBearingParty: 'TENANT', remark: '测试-勿用 其他费用',
      }],
    };
  }

  it('#269 缺省发生日按上海日历入账，账单与明细日期一致并落入所选科目', async () => {
    const room = await insertTenantSeasonV2Fixture({ label: '#269-上海发生日', lifecycleVersion: 1 });
    roomArrearsFixtures.push(room);
    const body = await roomArrearsBody(room);
    // 回到当日上海零点，确保 UTC 仍是前一天，且不会把测试登录令牌推到过期。
    const date = new Date().toISOString().slice(0, 10);
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${date}T00:00:00+08:00`) });
    let added: ApiResult;
    try {
      added = await req('POST', '/api/v1/finance/bills/room-arrears', { token: adminToken, body });
    } finally {
      vi.useRealTimers();
    }
    const { feeSubjectId } = body.items[0];
    expect(added.status, JSON.stringify(added.json)).toBe(201);
    expect(added.json.data).toMatchObject({
      contractId: room.id,
      tradeDate: date,
      items: [{ feeSubjectId, itemTradeDate: date, level1Code: '122', level2Code: 'other_misc' }],
    });
    const stored = await reloadCheckoutBill(previewOf(added).id!);
    const storedDate = new Date(`${date}T00:00:00Z`);
    expect(stored).toMatchObject({
      tradeDate: storedDate,
      tradeDirection: 'RECEIVABLE',
      items: [{ feeSubjectId, itemTradeDate: storedDate, tradeDirection: 'RECEIVABLE', level2Code: 'other_misc' }],
    });
  });

  it('#269 拒绝不存在、已停用、仅应付的科目，不写账单', async () => {
    const room = await insertTenantSeasonV2Fixture({ label: '#269-非法科目', lifecycleVersion: 1 });
    roomArrearsFixtures.push(room);
    const body = await roomArrearsBody(room, CHECKOUT_DATE);
    const [payable, inactive] = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const payable = await tx.feeSubject.findFirstOrThrow({
        where: { isActive: true, tradeDirection: 'PAYABLE', subjectCode: 'landlord_utility' },
      });
      const inactive = await tx.feeSubject.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          groupCode: '122',
          subjectCode: `测试-勿用-${randomUUID()}`,
          subjectName: '测试-勿用 停用应收科目',
          tradeDirection: 'RECEIVABLE',
          isActive: false,
        },
      });
      return [payable, inactive] as const;
    });
    roomArrearsSubjectIds.push(inactive.id);

    for (const [feeSubjectId, message] of [
      [randomUUID(), 'Unknown feeSubjectId'],
      [inactive.id, '请选择有效的应收科目'],
      [payable.id, '请选择有效的应收科目'],
    ]) {
      const result = await req('POST', '/api/v1/finance/bills/room-arrears', {
        token: adminToken,
        body: { ...body, items: [{ ...body.items[0], feeSubjectId }] },
      });
      expect(result.status, JSON.stringify(result.json)).toBe(400);
      expect(result.json.error?.code).toBe('VALIDATION_ERROR');
      expect(result.json.error?.message).toContain(message);
    }
    const manualBills = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financeBill.count({ where: { roomId: room.roomId, sourceType: 'MANUAL_ENTRY' } }),
    );
    expect(manualBills).toBe(0);
  });

  async function roomArrearsStaff(storeId: string, canViewTenantName: boolean) {
    const { token } = await createStaff({
      code: 'ARREARS-READ',
      dataRange: 'STORE',
      authCodes: [
        AUTH_CODES.FINANCE_BILL_CREATE,
        AUTH_CODES.FINANCE_BILL_VIEW,
        AUTH_CODES.FINANCE_BILL_SETTLE,
        AUTH_CODES.FINANCE_FLOW_VIEW,
      ],
      money: 'all',
      storeId,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: `测试-勿用 欠费财务${canViewTenantName ? '可看姓名' : '不可看姓名'}`,
      fieldMaskingConfig: { viewTenantsName: canViewTenantName },
      coreTenantFields: { tenantName: canViewTenantName },
    });
    expect((await switchContext(token, { mode: 'STORE', storeId })).status).toBe(200);
    return token;
  }

  async function financeExportRows(token: string, url: string) {
    const exported = await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
    expect(exported.statusCode).toBe(200);
    const workbook = XLSX.read(exported.rawPayload, { type: 'buffer' });
    return XLSX.utils.sheet_to_json<Record<string, string>>(workbook.Sheets[workbook.SheetNames[0]!]!);
  }

  async function expectRoomArrearsBillReads(
    token: string,
    bill: { id: string; billCode: string; contractId: string | null },
    date: string,
    counterpartyName: string,
  ) {
    const query = new URLSearchParams({ keyword: bill.billCode });
    const list = await req('GET', `/api/v1/finance/bills?${query}`, { token });
    expect(list.status).toBe(200);
    expect(list.json.data).toEqual([
      expect.objectContaining({ id: bill.id, contractId: bill.contractId, counterpartyName }),
    ]);
    const items = await req('GET', `/api/v1/finance/bill-items?startDate=${date}&endDate=${date}&pageSize=100`, { token });
    expect(items.status).toBe(200);
    expect(items.json.data).toContainEqual(expect.objectContaining({ billId: bill.id, counterpartyName }));
    const detail = await req('GET', `/api/v1/finance/bills/${bill.id}`, { token });
    expect(detail.status).toBe(200);
    expect(detail.json.data).toMatchObject({ id: bill.id, contractId: bill.contractId, counterpartyName });

    for (const viewMode of ['summary', 'items']) {
      const rows = await financeExportRows(token, `/api/v1/finance/bills/export?${query}&viewMode=${viewMode}`);
      expect(rows).toEqual([expect.objectContaining({ 账单编号: bill.billCode, 收付款人: counterpartyName })]);
    }
  }

  it.each([
    { businessType: 'WHOLE', lifecycleVersion: 2, date: PERIOD_END_CHECKOUT, previousDate: '2027-02-25' },
    { businessType: 'JOINT', lifecycleVersion: 1, date: '2026-11-28', previousDate: CHECKOUT_DATE },
  ] as const)('#258 $businessType 在租欠费以合同租客入账，50.00 进入试算、审批冻结与开单（v$lifecycleVersion）', async ({
    businessType, lifecycleVersion, date, previousDate,
  }) => {
    const current = await insertTenantSeasonV2Fixture({
      label: `#258-${businessType}`, businessType, lifecycleVersion,
      ...(lifecycleVersion === 1 ? { rentPrice: '0.00' } : {}),
    });
    roomArrearsFixtures.push(current);
    if (lifecycleVersion === 2) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.financeBill.updateMany({
          where: { contractId: current.id, sourceType: 'CONTRACT_CYCLE', debtAmount: '0.00' },
          data: { billStatus: 'SETTLED' },
        }),
      );
    }
    const sibling = businessType === 'JOINT' ? await insertTenantSeasonV2Fixture({
      label: '#258-同套另一间', businessType, lifecycleVersion, housingId: current.housingId, rentPrice: '0.00',
    }) : null;
    if (sibling) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.room.update({ where: { id: current.roomId }, data: { activeContractId: null } }),
      );
    }
    const trial = () => tenantPreview(current.id, adminToken, { actualCheckoutDate: date });
    const submit = (preview: PreviewData) => req(
      'POST',
      `/api/v1/contracts/${current.id}/checkout?${new URLSearchParams({ previewBillLineKeys: preview.previewBillLineKeys! })}`,
      {
        token: adminToken,
        body: {
          actualCheckoutDate: date,
          checkoutTypeCode: 'normal_expire',
          version: current.version,
          ...(preview.settlement && {
            settlementRefundLines: preview.settlement.refundLines,
            settlementDeductLines: preview.settlement.deductLines,
          }),
        },
      },
    );

    await setTenantCheckoutGate(true);
    try {
      const before = await trial();
      expect(before.status).toBe(200);
      expect(previewOf(before)).toMatchObject({ unpaidBillsTotal: '0.00', netRefundOrCollect: '600.00' });
      const body = { ...await roomArrearsBody(current, date), counterpartyName: '测试-勿用 非本合同租客' };
      if (sibling) {
        const forged = await req('POST', '/api/v1/finance/bills/room-arrears', {
          token: adminToken, body: { ...body, contractId: sibling.id },
        });
        expect(forged.status).toBe(400);
        expect(forged.json.error?.message).toContain('contractId');
      }
      const added = await req('POST', '/api/v1/finance/bills/room-arrears', { token: adminToken, body });
      expect(added.status, JSON.stringify(added.json)).toBe(201);
      expect(added.json.data).toMatchObject({
        contractId: current.id, sourceType: 'MANUAL_ENTRY', tradeDirection: 'RECEIVABLE', debtAmount: '50.00',
        counterpartyName: current.name,
      });
      const stored = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.financeBill.findUniqueOrThrow({ where: { id: previewOf(added).id! } }),
      );
      expect(stored).toMatchObject({
        roomId: current.roomId, housingId: current.housingId, contractId: current.id, counterpartyName: current.name,
      });
      const early = await tenantPreview(current.id, adminToken, { actualCheckoutDate: previousDate });
      expect(early.status).toBe(200);
      expect(previewOf(early)).toMatchObject({ unpaidBillsTotal: '0.00', unpaidBills: [] });
      if (sibling) {
        const siblingPreview = await tenantPreview(sibling.id, adminToken, { actualCheckoutDate: date });
        expect(siblingPreview.status).toBe(200);
        expect(previewOf(siblingPreview)).toMatchObject({ unpaidBillsTotal: '0.00', unpaidBills: [] });
      }
      const stale = await submit(previewOf(before));
      expect(stale.status, JSON.stringify(stale.json)).toBe(409);
      expect(stale.json.error).toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('请重新试算') });
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        const unchanged = await tx.contractTreaty.findUniqueOrThrow({ where: { id: current.id } });
        expect(unchanged).toMatchObject({ contractStatus: 'ACTIVE', version: current.version });
        expect(await tx.approvalInstance.count({ where: { bizEntityId: current.id, bizScene: 'TENANT_CHECKOUT' } })).toBe(0);
      });

      const after = await trial();
      expect(after.status).toBe(200);
      const preview = previewOf(after);
      expect(preview).toMatchObject({ unpaidBillsTotal: '50.00', netRefundOrCollect: '550.00' });
      expect(preview.unpaidBills).toEqual([expect.objectContaining({ id: stored.id, debtAmount: '50.00' })]);
      const submitted = await submit(preview);
      expect(submitted.status, JSON.stringify(submitted.json)).toBe(200);
      expect(previewOf(submitted).contractStatus).toBe('CHECKING_OUT');
      const approval = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.approvalInstance.findFirstOrThrow({ where: { bizEntityId: current.id, bizScene: 'TENANT_CHECKOUT' } }),
      );
      expect(approval.payloadSnapshot).toMatchObject({
        preview: { unpaidBillsTotal: '50.00', netRefundOrCollect: '550.00' },
        ...(lifecycleVersion === 1
          ? { legacyTenantBillLineKeys: preview.previewBillLineKeys }
          : {
              tenantV2Settlement: {
                deductLines: [expect.objectContaining({ key: 'unpaid_debt', amount: '50.00' })],
                netRefundOrCollect: '550.00',
              },
            }),
      });
      if (lifecycleVersion === 2) {
        const afterFreeze = await req('POST', '/api/v1/finance/bills/room-arrears', { token: adminToken, body });
        expect(afterFreeze.status).toBe(409);
        expect(afterFreeze.json.error?.message).toContain('退房结算已冻结');
        const manualBills = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
          tx.financeBill.count({ where: { roomId: current.roomId, sourceType: 'MANUAL_ENTRY' } }),
        );
        expect(manualBills).toBe(1);
      }
      expect(await settlementBills(current.id)).toEqual([]);
      await approveTenantCheckout(current.id);
      const bills = await settlementBills(current.id);
      expect(bills).toHaveLength(1);
      expect(bills[0].tradeDirection).toBe('PAYABLE');
      expect(toMoneyStr(bills[0].receivableAmount)).toBe('550.00');
    } finally {
      await setTenantCheckoutGate(false);
    }
  });

  it('#258 无姓名可见权限时，在租欠费无需传姓名，创建响应脱敏且落库为合同租客', async () => {
    const current = await insertTenantSeasonV2Fixture({ label: '#258-姓名脱敏', lifecycleVersion: 1 });
    roomArrearsFixtures.push(current);
    const { token } = await createStaff({
      code: 'ARREARS',
      dataRange: 'STORE',
      authCodes: [AUTH_CODES.FINANCE_BILL_CREATE],
      money: 'all',
      storeId: current.storeId,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 欠费录入',
      fieldMaskingConfig: { viewTenantsName: false },
      coreTenantFields: { tenantName: false },
    });
    expect((await switchContext(token, { mode: 'STORE', storeId: current.storeId })).status).toBe(200);
    const added = await req('POST', '/api/v1/finance/bills/room-arrears', {
      token, body: await roomArrearsBody(current, CHECKOUT_DATE),
    });
    expect(added.status, JSON.stringify(added.json)).toBe(201);
    expect(added.json.data).toMatchObject({ contractId: current.id, counterpartyName: maskPersonName(current.name) });
    const stored = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financeBill.findUniqueOrThrow({ where: { id: previewOf(added).id! } }),
    );
    expect(stored).toMatchObject({ contractId: current.id, counterpartyName: current.name });
  });

  it('#258 同一受限员工创建及收款后，财务账单和关联流水的读取及导出均遮蔽姓名', async () => {
    const current = await insertTenantSeasonV2Fixture({ label: '#258-财务姓名遮蔽', lifecycleVersion: 1 });
    roomArrearsFixtures.push(current);
    const restrictedToken = await roomArrearsStaff(current.storeId, false);
    const visibleToken = await roomArrearsStaff(current.storeId, true);
    const date = '2027-02-24';
    const added = await req('POST', '/api/v1/finance/bills/room-arrears', {
      token: restrictedToken, body: await roomArrearsBody(current, date),
    });
    expect(added.status, JSON.stringify(added.json)).toBe(201);
    const maskedName = maskPersonName(current.name);
    expect(added.json.data).toMatchObject({ contractId: current.id, counterpartyName: maskedName });
    const bill = await reloadCheckoutBill(previewOf(added).id!);
    expect(bill).toMatchObject({ roomId: current.roomId, contractId: current.id, counterpartyName: current.name });

    await expectRoomArrearsBillReads(restrictedToken, bill, date, maskedName);
    await expectRoomArrearsBillReads(visibleToken, bill, date, current.name);

    const nameQuery = new URLSearchParams({ keyword: current.name });
    const hiddenByName = await req('GET', `/api/v1/finance/bills?${nameQuery}`, { token: restrictedToken });
    expect(hiddenByName.status).toBe(200);
    expect(hiddenByName.json.data).toEqual([]);
    expect(await financeExportRows(restrictedToken, `/api/v1/finance/bills/export?${nameQuery}`)).toEqual([]);
    const visibleByName = await req('GET', `/api/v1/finance/bills?${nameQuery}`, { token: visibleToken });
    expect(visibleByName.status).toBe(200);
    expect(visibleByName.json.data).toEqual([
      expect.objectContaining({ id: bill.id, counterpartyName: current.name }),
    ]);

    // 种子商户钱包费率为 3‰，线上备注也会引用账单姓名。
    const settled = await req('POST', `/api/v1/finance/bills/${bill.id}/settle`, {
      token: restrictedToken,
      headers: { 'Idempotency-Key': `test-258-${randomUUID()}` },
      body: {
        paymentMethodCode: 'online_collect',
        tradeAmount: '50.00',
        transactionAt: `${date}T12:00:00.000Z`,
        evidencePictureUrls: [],
        version: bill.version,
      },
    });
    expect(settled.status, JSON.stringify(settled.json)).toBe(200);
    const flow = settled.json.data as { id: string; serialNumber: string };
    const linkedBill = { billId: bill.id, billCode: bill.billCode };
    expect(settled.json.data).toMatchObject({
      companyServiceFee: '0.15',
      counterpartyName: maskedName,
      linkedBills: [expect.objectContaining({ ...linkedBill, counterpartyName: maskedName })],
      remark: expect.stringContaining(`收取${maskedName}49.85元`),
    });

    for (const [token, name] of [[restrictedToken, maskedName], [visibleToken, current.name]] as const) {
      const remark = expect.stringContaining(`收取${name}49.85元`);
      const bySerial = new URLSearchParams({ keyword: flow.serialNumber });
      const list = await req('GET', `/api/v1/finance/flows?${bySerial}`, { token });
      expect(list.status).toBe(200);
      expect(list.json.data).toEqual([expect.objectContaining({
        id: flow.id,
        counterpartyName: name,
        linkedBills: [expect.objectContaining({ ...linkedBill, counterpartyName: name })],
        remark,
      })]);
      const detail = await req('GET', `/api/v1/finance/bills/${bill.id}`, { token });
      expect(detail.status).toBe(200);
      expect(detail.json.data).toMatchObject({
        counterpartyName: name, flows: [expect.objectContaining({ id: flow.id, remark })],
      });
      for (const viewMode of ['summary', 'items']) {
        const rows = await financeExportRows(token, `/api/v1/finance/flows/export?viewMode=${viewMode}&storeId=${current.storeId}`);
        expect(rows.filter((row) => row.财务流水号 === flow.serialNumber)).toEqual([
          expect.objectContaining({ 收付款人: name, 备注: remark }),
        ]);
      }
    }
    const hiddenFlowByName = await req('GET', `/api/v1/finance/flows?${nameQuery}`, { token: restrictedToken });
    expect(hiddenFlowByName.status).toBe(200);
    expect(hiddenFlowByName.json.data).toEqual([]);
    const visibleFlowByName = await req('GET', `/api/v1/finance/flows?${nameQuery}`, { token: visibleToken });
    expect(visibleFlowByName.status).toBe(200);
    expect(visibleFlowByName.json.data).toEqual([
      expect.objectContaining({ id: flow.id, counterpartyName: current.name }),
    ]);
  });

  it('#258 空置房间以手填姓名入账，仍不关联合同', async () => {
    const former = await insertTenantSeasonV2Fixture({ label: '#258-空置', lifecycleVersion: 1, contractStatus: 'SETTLED_CLOSED' });
    roomArrearsFixtures.push(former);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.room.update({ where: { id: former.roomId }, data: { leaseState: 'VACANT', activeContractId: null } }),
    );
    const body = await roomArrearsBody(former, CHECKOUT_DATE);
    const missingName = await req('POST', '/api/v1/finance/bills/room-arrears', { token: adminToken, body });
    expect(missingName.status).toBe(400);
    expect(missingName.json.error?.message).toContain('请输入收费对象姓名');
    const counterpartyName = '测试-勿用 空置手填对象';
    const added = await req('POST', '/api/v1/finance/bills/room-arrears', {
      token: adminToken, body: { ...body, counterpartyName },
    });
    expect(added.status, JSON.stringify(added.json)).toBe(201);
    expect(added.json.data).toMatchObject({ contractId: null, debtAmount: '50.00', counterpartyName });
    const stored = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financeBill.findUniqueOrThrow({ where: { id: previewOf(added).id! } }),
    );
    expect(stored).toMatchObject({ roomId: former.roomId, contractId: null, counterpartyName });
    const restrictedToken = await roomArrearsStaff(former.storeId, false);
    await expectRoomArrearsBillReads(restrictedToken, stored, CHECKOUT_DATE, maskPersonName(counterpartyName));
  });

  it('清单#2 R2财务与R3店长：浦东 v2 租客合同 preview+checkout 200；他店 404', async () => {
    await switchContext(financeToken, { mode: 'STORE', storeId: DEMO_IDS.storePudong });
    const financeOwn = await tenantPreview(sharedPudongId, financeToken);
    expect(financeOwn.status).toBe(200);
    expect(financeOwn.json.data).toHaveProperty('settlement');
    expect((await tenantPreview(sharedXuhuiId, financeToken)).status).toBe(404);
    const financeExec = await insertTenantSeasonV2Fixture({ label: '财务执行', withSeasonBill: true });
    const financeDone = await tenantCheckout(financeExec.id, financeToken, financeExec.version, {
      penaltyAmount: '0.00',
    });
    expect(financeDone.status).toBe(200);

    await switchContext(managerToken, { mode: 'STORE', storeId: DEMO_IDS.storePudong });
    const extra = await insertTenantSeasonV2Fixture({ label: '店长读本', withSeasonBill: true });
    const managerOwn = await tenantPreview(extra.id, managerToken);
    expect(managerOwn.status).toBe(200);
    expect((await tenantPreview(sharedXuhuiId, managerToken)).status).toBe(404);
    const managerDone = await tenantCheckout(extra.id, managerToken, extra.version, { penaltyAmount: '0.00' });
    expect(managerDone.status).toBe(200);
  });

  it('清单#3 R4业务员：本人 v2 合同 200，他人 404', async () => {
    const own = await tenantPreview(salesmanContractId, salesmanToken);
    expect(own.status).toBe(200);
    expect((await tenantPreview(sharedPudongId, salesmanToken)).status).toBe(404);
    expect((await tenantCheckout(sharedPudongId, salesmanToken, 1)).status).toBe(404);
    const done = await tenantCheckout(salesmanContractId, salesmanToken, 1, { penaltyAmount: '0.00' });
    expect(done.status).toBe(200);
  });

  it('清单#5 asymmetricToken：租客 settlement.netRefundOrCollect 明文', async () => {
    const seen = await tenantPreview(asymmetricTenantId, asymmetricToken, withPrepaidElectricity());
    expect(seen.status).toBe(200);
    expect(previewOf(seen).settlement?.netRefundOrCollect).toBe('2289.96');
    expect(previewOf(seen).settlement?.moneyVisible).toBe(true);
  });

  it('清单#6 readOnlyToken：预览 settlement 全遮蔽、不可确认、执行 403、注释无数字', async () => {
    const seen = await tenantPreview(readOnlyContractId, readOnlyToken, withPrepaidElectricity());
    expect(seen.status).toBe(200);
    const body = previewOf(seen);
    const st = body.settlement!;
    expect(st.settlementDisplayTotal).toBe(REDACTED_MONEY);
    expect(st.netRefundOrCollect).toBe(REDACTED_MONEY);
    expect(st.refundTotal).toBe(REDACTED_MONEY);
    expect(st.deductTotal).toBe(REDACTED_MONEY);
    expect(st.refundLines.map((l) => l.amount)).toEqual(st.refundLines.map(() => REDACTED_MONEY));
    expect(st.deductLines.map((l) => l.amount)).toEqual(st.deductLines.map(() => REDACTED_MONEY));
    expect(body.canConfirmCheckout).toBe(false);
    for (const line of [...st.refundLines, ...st.deductLines]) {
      expect(line.comment).not.toMatch(/\d/);
    }
    const denied = await tenantCheckout(readOnlyContractId, readOnlyToken, 1, { penaltyAmount: '0.00' });
    expect(denied.status).toBe(403);
  });

  it('清单#6 租客信息 tab：有权限明文、无权限姓名电话证件银行卡掩码', async () => {
    const current = await insertTenantSeasonV2Fixture({ label: '租客信息掩码', withSeasonBill: true });
    const bankNo = '6222021001113334444';
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.contractTreaty.update({
        where: { id: current.id },
        data: {
          payeeName: current.name,
          payeeBankAccountEncrypted: encryptPii(bankNo),
          payeeBankAccountMasked: maskBankAccount(bankNo),
          payeeBankName: '招商银行',
          idAddress: '测试-勿用 上海市浦东新区示例路1号',
        },
      });
    });
    const adminDetail = await req('GET', `/api/v1/contracts/${current.id}`, { token: adminToken });
    expect(adminDetail.status).toBe(200);
    const adminData = (adminDetail.json as { data: Record<string, unknown> }).data;
    expect(adminData.counterpartyNameSnapshot).toBe(`测试-勿用 李四-租客信息掩码`);
    expect(adminData.counterpartyPhoneMasked).toMatch(/^\d{3}\*{4}\d{4}$/);
    const adminBank = adminData.refundBank as { accountNumberMasked: string } | null;
    expect(adminBank?.accountNumberMasked).toBe(maskBankAccount(bankNo));
    expect(adminData.idAddress).toBe('测试-勿用 上海市浦东新区示例路1号');
    expect(Object.prototype.hasOwnProperty.call(adminData, 'counterpartyIdNumber')).toBe(false);
    const maskedDetail = await req('GET', `/api/v1/contracts/${current.id}`, { token: readOnlyToken });
    expect(maskedDetail.status).toBe(200);
    const maskedData = (maskedDetail.json as { data: Record<string, unknown> }).data;
    const plainName = `测试-勿用 李四-租客信息掩码`;
    expect(maskedData.counterpartyNameSnapshot).toBe(maskPersonName(plainName));
    expect(String(maskedData.counterpartyPhoneMasked)).toBe(REDACTED_PHONE);
    expect(maskedData.refundBank).toBeNull();
    expect(maskedData.idAddress).toBeNull();
    expect(Object.prototype.hasOwnProperty.call(maskedData, 'counterpartyIdNumber')).toBe(false);
  });

  it('清单#7 checkout 后 GET contract 响应无 refundAccountEncrypted', async () => {
    const current = await insertTenantSeasonV2Fixture({ label: '退款账户', withSeasonBill: true });
    const done = await tenantCheckout(current.id, adminToken, current.version, {
      refundAccountNo: '6222021001113334444',
      refundBankName: '招商银行',
      refundAccountName: current.name,
      penaltyAmount: '0.00',
    });
    expect(done.status).toBe(200);
    const detail = await req('GET', `/api/v1/contracts/${current.id}`, { token: adminToken });
    expect(detail.status).toBe(200);
    const record = (detail.json as { data?: Record<string, unknown> }).data ?? detail.json;
    expect(record).not.toHaveProperty('refundAccountEncrypted');
  });

  it('清单#8 POST checkout body penaltyAmount=*** -> 400', async () => {
    const current = await insertTenantSeasonV2Fixture({ label: '掩码违约金', withSeasonBill: true });
    const bad = await tenantCheckout(current.id, adminToken, current.version, {
      penaltyAmount: REDACTED_MONEY,
    });
    expect(bad.status).toBe(400);
  });

  it('清单#9 v1 lifecycleVersion=1 预览无 settlement，字段与旧版一致', async () => {
    const seen = await tenantPreview(v1TenantId, adminToken);
    expect(seen.status).toBe(200);
    const body = previewOf(seen);
    expect(body.settlement).toBeUndefined();
    expect(body.lifecycleVersion).toBeUndefined();
    expect(body.depositHeld).toBe('600.00');
    expect(body.proratedRentAmount).toBe('0.00');
    expect(body.unpaidBillsTotal).toBe('0.00');
    expect(body.extraDeductTotal).toBe('0.00');
    expect(body.extraRefundTotal).toBe('0.00');
    expect(body.netRefundOrCollect).toBe('600.00');
    expect(body.settlementDirection).toBe('PAY_TO_COUNTERPARTY');
  });

  it('清单#10 noCheckoutToken preview+execute 403', async () => {
    expect((await tenantPreviewHttp(sharedPudongId, noCheckoutToken)).status).toBe(403);
    expect((await tenantCheckout(sharedPudongId, noCheckoutToken, 1)).status).toBe(403);
  });

  it('清单#11 otherStoreToken 他店 404；betaToken 404', async () => {
    const own = await tenantPreview(sharedXuhuiId, otherStoreToken, {
      actualCheckoutDate: CHECKOUT_DATE,
    });
    expect(own.status).toBe(200);
    expect((await tenantPreview(sharedPudongId, otherStoreToken)).status).toBe(404);
    expect((await tenantCheckout(sharedPudongId, otherStoreToken, 1)).status).toBe(404);
    expect((await tenantPreview(sharedPudongId, betaToken)).status).toBe(404);
    expect((await tenantCheckout(sharedPudongId, betaToken, 1)).status).toBe(404);
  });

  it('清单#12 同 version 二次 checkout 409', async () => {
    const current = await insertTenantSeasonV2Fixture({ label: '重复提交', withSeasonBill: true });
    const first = await tenantCheckout(current.id, adminToken, current.version, { penaltyAmount: '0.00' });
    expect(first.status).toBe(200);
    const second = await tenantCheckout(current.id, adminToken, current.version, { penaltyAmount: '0.00' });
    expect(second.status).toBe(409);
  });

  it('金额核对1：季付首日退房 preview -2289.96，结算单 PAYABLE 2289.96 且明细>=4', async () => {
    const current = await insertTenantSeasonV2Fixture({ label: '核对1', withSeasonBill: true });
    const seen = await tenantPreview(current.id, adminToken, withPrepaidElectricity());
    expect(seen.status).toBe(200);
    expectV2Display(previewOf(seen), '-2289.96');
    const done = await tenantCheckout(current.id, adminToken, current.version, { penaltyAmount: '0.00' });
    expect(done.status).toBe(200);
    await expectCheckoutSettlementBill(current.id, {
      direction: 'PAYABLE',
      amount: '2289.96',
      lines: CHECKOUT_SETTLEMENT_LINES_CASE1,
    });
  });

  it('金额核对2：违约 600 -> -1689.96', async () => {
    const current = await insertTenantSeasonV2Fixture({ label: '核对2', withSeasonBill: true });
    const seen = await tenantPreview(current.id, adminToken, withPrepaidElectricity({ penaltyAmount: '600.00' }));
    expect(seen.status).toBe(200);
    expectV2Display(previewOf(seen), '-1689.96');
    const done = await tenantCheckout(current.id, adminToken, current.version, { penaltyAmount: '600.00' });
    expect(done.status).toBe(200);
    await expectCheckoutSettlementBill(current.id, {
      direction: 'PAYABLE',
      amount: '1689.96',
      lines: CHECKOUT_SETTLEMENT_LINES_CASE2,
    });
    const { billId: settledBillId } = await settleCheckoutBill(current.id, '1689.96');
    const settledBill = await reloadCheckoutBill(settledBillId);
    expect(settledBill.billStatus).toBe('SETTLED');
    expect(toMoneyStr(settledBill.realAmount)).toBe('1689.96');
    expect(toMoneyStr(settledBill.debtAmount)).toBe('0.00');
    const settledRows = sortSettlementItems(
      settledBill.items.map((item) => ({
        level1Code: item.level1Code,
        level2Code: item.level2Code,
        tradeDirection: item.tradeDirection as 'PAYABLE' | 'RECEIVABLE',
        amount: toMoneyStr(item.amount),
      })),
    ).map((row) => {
      const match = settledBill.items.find(
        (item) =>
          item.level1Code === row.level1Code &&
          item.level2Code === row.level2Code &&
          item.tradeDirection === row.tradeDirection &&
          toMoneyStr(item.amount) === row.amount,
      );
      return { ...row, realAmount: toMoneyStr(match!.realAmount) };
    });
    expect(sortSettlementItems(settledRows.map(({ level1Code, level2Code, tradeDirection, amount, realAmount }) => ({ level1Code, level2Code, tradeDirection, amount, realAmount })))).toEqual(
      sortSettlementItems(CHECKOUT_SETTLEMENT_LINES_CASE2.map((row) => ({ ...row, realAmount: row.amount }))),
    );
    await assertBillFinanceInvariants(settledBillId);
  });

  async function checkoutMixedSettlementFixture(label: string, settlementRefundLines?: Array<{
    feeName: string; amount: string; level1Code: string | null; level2Code: string | null;
  }>) {
    const current = await insertTenantSeasonV2Fixture({ label, withSeasonBill: true });
    const done = await tenantCheckout(current.id, adminToken, current.version, {
      penaltyAmount: '600.00', settlementRefundLines,
    });
    expect(done.status).toBe(200);
    await expectCheckoutSettlementBill(current.id, {
      direction: 'PAYABLE',
      amount: '1689.96',
      lines: CHECKOUT_SETTLEMENT_LINES_CASE2,
    });
    const bills = await settlementBills(current.id);
    return { current, billId: bills[0]!.id };
  }

  it('混向结算单：全额核销后分摊合计等于流水且明细已收等于分摊合计', async () => {
    const { billId } = await checkoutMixedSettlementFixture('混向全额');
    const settleRes = await req('POST', `/api/v1/finance/bills/${billId}/settle`, {
      token: adminToken,
      headers: { 'Idempotency-Key': `tenant-checkout-settle-${randomUUID()}` },
      body: {
        paymentMethodCode: 'cash',
        tradeAmount: '1689.96',
        transactionAt: new Date().toISOString(),
        evidencePictureUrls: [],
        version: (await reloadCheckoutBill(billId)).version,
      },
    });
    expect(settleRes.status).toBe(200);
    const flowPayload = (settleRes.json as { data: { id: string; serialNumber: string; tradeAmount: string; itemDetails: Array<{ allocatedAmount: string; level2Code: string }> } }).data;
    sumSignedItemDetails(flowPayload.itemDetails, flowPayload.tradeAmount);
    const penaltyRow = flowPayload.itemDetails.find((row) => row.level2Code === 'late_fee');
    expect(penaltyRow?.allocatedAmount).toBe('-600.00');
    const list = await req('GET', `/api/v1/finance/flows?keyword=${encodeURIComponent(flowPayload.serialNumber)}`, {
      token: adminToken,
    });
    expect(list.status).toBe(200);
    const listed = (list.json.data as unknown as typeof flowPayload[]).find((f) => f.id === flowPayload.id);
    expect(listed).toBeDefined();
    sumSignedItemDetails(listed!.itemDetails, '1689.96');
    const detail = await req('GET', `/api/v1/finance/bills/${billId}`, { token: adminToken });
    expect(detail.status).toBe(200);
    const { items, flows } = detail.json.data as {
      items: Array<{ id: string; level2Code: string }>;
      flows: Array<{ id: string; billItemId: string; allocatedAmount: string }>;
    };
    const billFlows = flows.filter((flow) => flow.id === flowPayload.id);
    expect(billFlows).toHaveLength(5);
    const subjects = new Map(items.map((item) => [item.id, item.level2Code]));
    expect(Object.fromEntries(billFlows.map((flow) => [subjects.get(flow.billItemId), flow.allocatedAmount]))).toEqual({
      deposit: '600.00', rent: '1483.70', tenant_mgmt: '158.26', electricity_fee: '48.00', late_fee: '-600.00',
    });
    sumSignedItemDetails(billFlows, '1689.96');
    const exportBin = await app.inject({
      method: 'GET',
      url: `/api/v1/finance/flows/export?viewMode=items&keyword=${encodeURIComponent(flowPayload.serialNumber)}`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(exportBin.statusCode).toBe(200);
    const wb = XLSX.read(exportBin.rawPayload, { type: 'buffer' });
    type ExportRow = { 财务流水号: string; 收支原因: string; 实付金额: number; 收付标记: string };
    const exportRows = XLSX.utils.sheet_to_json<ExportRow>(wb.Sheets[wb.SheetNames[0]!]!);
    expect(exportRows).toHaveLength(5);
    expect(exportRows.map((row) => row.财务流水号)).toEqual(Array(5).fill(flowPayload.serialNumber));
    expect(exportRows.filter((row) => row.收支原因.startsWith('违约金：'))).toEqual([
      expect.objectContaining({ 实付金额: -600, 收付标记: '支出' }),
    ]);
    const exportSum = exportRows.reduce((acc, row) => acc + row.实付金额, 0);
    expect(exportSum.toFixed(2)).toBe('1689.96');
    const { flowId } = { flowId: flowPayload.id };
    const bill = await reloadCheckoutBill(billId);
    expect(bill.billStatus).toBe('SETTLED');
    await assertBillFinanceInvariants(billId);
    const allocs = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.financeFlowAllocation.findMany({ where: { billId, flowId } }),
    );
    const billForDir = await reloadCheckoutBill(billId);
    const itemDir = new Map(billForDir.items.map((it) => [it.id, it.tradeDirection]));
    let primarySum = new Prisma.Decimal(0);
    let offsetSum = new Prisma.Decimal(0);
    for (const a of allocs) {
      const dir = itemDir.get(a.billItemId);
      if (dir === billForDir.tradeDirection) primarySum = primarySum.plus(a.allocatedAmount);
      else offsetSum = offsetSum.plus(a.allocatedAmount);
    }
    expect(toMoneyStr(primarySum.minus(offsetSum))).toBe('1689.96');
    expect(allocs).toHaveLength(5);
  });

  it('混向结算单：全额核销后红冲，单据 PENDING 且各明细已收归零', async () => {
    const { billId } = await checkoutMixedSettlementFixture('混向红冲');
    const billBefore = await reloadCheckoutBill(billId);
    const settleFirst = await req('POST', `/api/v1/finance/bills/${billId}/settle`, {
      token: adminToken,
      headers: { 'Idempotency-Key': `tenant-checkout-rev-settle-${randomUUID()}` },
      body: {
        paymentMethodCode: 'cash',
        tradeAmount: '1689.96',
        transactionAt: new Date().toISOString(),
        evidencePictureUrls: [],
        version: billBefore.version,
      },
    });
    expect(settleFirst.status).toBe(200);
    const flowId = (settleFirst.json as { data: { id: string; version: number; serialNumber: string } }).data.id;
    const flowVersion = (settleFirst.json as { data: { version: number } }).data.version;
    const flowSerial = (settleFirst.json as { data: { serialNumber: string } }).data.serialNumber;
    const rev = await req('POST', `/api/v1/finance/flows/${flowId}/reverse`, {
      token: adminToken,
      headers: { 'Idempotency-Key': `tenant-checkout-rev-${randomUUID()}` },
      body: { reverseReason: '测试-勿用 退房结算红冲', version: flowVersion },
    });
    expect(rev.status).toBe(200);
    const bill = await reloadCheckoutBill(billId);
    expect(bill.billStatus).toBe('PENDING');
    expect(toMoneyStr(bill.realAmount)).toBe('0.00');
    expect(toMoneyStr(bill.debtAmount)).toBe('1689.96');
    for (const item of bill.items) {
      expect(toMoneyStr(item.realAmount)).toBe('0.00');
    }
    await assertBillFinanceInvariants(billId);
    const flowList = await req('GET', `/api/v1/finance/flows?keyword=${encodeURIComponent(flowSerial)}`, {
      token: adminToken,
    });
    const reversedOrig = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.financeFlowRecord.findUniqueOrThrow({
        where: { id: flowId },
        include: { allocations: { include: { bill: true } } },
      }),
    );
    expect(reversedOrig.isReversed).toBe(true);
    expect(reversedOrig.allocations.length).toBe(5);
    const listedOrig = (
      flowList.json.data as unknown as Array<{ id: string; linkedBills: Array<{ billCode: string }>; itemDetails: unknown[] }>
    ).find((f) => f.id === flowId);
    expect(listedOrig?.linkedBills.map((linked) => linked.billCode)).toEqual([billBefore.billCode]);
    expect(listedOrig?.itemDetails.length).toBe(5);
  });

  it('普通账单核销后红冲仍保留原流水关联与分摊', async () => {
    const rentSubject = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.feeSubject.findFirstOrThrow({ where: { subjectCode: 'rent' } }),
    );
    const billId = randomUUID();
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.financeBill.create({
        data: {
          id: billId,
          companyId: DEMO_IDS.companyAlpha,
          billCode: `ZD-PROBE-R4-${billId.slice(0, 6)}`,
          storeId: DEMO_IDS.storePudong,
          sourceType: 'CONTRACT_CYCLE',
          tradeDirection: 'RECEIVABLE',
          counterpartyType: 'TENANT',
          counterpartyName: '测试-勿用红冲探针',
          propertyAddressSnapshot: '测试-勿用',
          billTerm: '探针',
          tradeDate: new Date(`${CHECKOUT_DATE}T00:00:00.000Z`),
          receivableAmount: '100.00',
          realAmount: '0.00',
          debtAmount: '100.00',
          billStatus: 'PENDING',
          isBadDebt: false,
          items: {
            create: {
              companyId: DEMO_IDS.companyAlpha,
              billItemCode: `ZDMX-PROBE-${randomUUID().slice(0, 6)}`,
              feeSubjectId: rentSubject.id,
              level1Code: rentSubject.groupCode,
              level2Code: rentSubject.subjectCode,
              tradeDirection: 'RECEIVABLE',
              itemTradeDate: new Date(`${CHECKOUT_DATE}T00:00:00.000Z`),
              amount: '100.00',
            },
          },
        },
      });
    });
    const billLoaded = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.financeBill.findUniqueOrThrow({ where: { id: billId } }),
    );
    const settle = await req('POST', `/api/v1/finance/bills/${billId}/settle`, {
      token: adminToken,
      headers: { 'Idempotency-Key': `tenant-checkout-probe-${randomUUID()}` },
      body: {
        paymentMethodCode: 'cash',
        tradeAmount: '100.00',
        transactionAt: new Date().toISOString(),
        evidencePictureUrls: [],
        version: billLoaded.version,
      },
    });
    expect(settle.status).toBe(200);
    const flowId = (settle.json as { data: { id: string; version: number } }).data.id;
    const flowVersion = (settle.json as { data: { version: number } }).data.version;
    const rev = await req('POST', `/api/v1/finance/flows/${flowId}/reverse`, {
      token: adminToken,
      headers: { 'Idempotency-Key': `tenant-checkout-probe-rev-${randomUUID()}` },
      body: { reverseReason: '测试-勿用 探针红冲', version: flowVersion },
    });
    expect(rev.status).toBe(200);
    const orig = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.financeFlowRecord.findUniqueOrThrow({
        where: { id: flowId },
        include: { allocations: { include: { bill: true } } },
      }),
    );
    expect(orig.allocations.length).toBe(1);
    expect(orig.allocations[0]?.bill.billCode).toBe(billLoaded.billCode);
    const flowSerial = (settle.json as { data: { serialNumber: string } }).data.serialNumber;
    const detail = await req('GET', `/api/v1/finance/flows?keyword=${encodeURIComponent(flowSerial)}`, {
      token: adminToken,
    });
    const flowPages = detail.json.data as unknown as Array<{ id: string; linkedBills: Array<{ billCode: string }> }>;
    const hit = flowPages.find((f) => f.id === flowId);
    expect(hit?.linkedBills.some((b) => b.billCode === billLoaded.billCode)).toBe(true);
  });

  it('混向结算单：批量核销分摊合计等于流水', async () => {
    const { billId } = await checkoutMixedSettlementFixture('混向批量');
    const bill = await reloadCheckoutBill(billId);
    const debtBefore = toMoneyStr(bill.debtAmount);
    const batch = await req('POST', '/api/v1/finance/bills/batch-settle', {
      token: adminToken,
      headers: { 'Idempotency-Key': `tenant-checkout-batch-${randomUUID()}` },
      body: {
        billIds: [billId],
        paymentMethodCode: 'cash',
        transactionAt: new Date().toISOString(),
      },
    });
    expect(batch.status).toBe(200);
    const settled = await reloadCheckoutBill(billId);
    expect(settled.billStatus).toBe('SETTLED');
    expect(toMoneyStr(settled.debtAmount)).toBe('0.00');
    for (const item of settled.items) {
      expect(toMoneyStr(item.realAmount)).toBe(toMoneyStr(item.amount));
    }
    await assertBillFinanceInvariants(billId);
    const flowKey = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const alloc = await tx.financeFlowAllocation.findFirst({ where: { billId }, orderBy: { createdAt: 'desc' } });
      return alloc?.flowId ?? null;
    });
    expect(flowKey).toBeTruthy();
    const allocs = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.financeFlowAllocation.findMany({ where: { billId, flowId: flowKey! } }),
    );
    const billForDir = await reloadCheckoutBill(billId);
    const itemDir = new Map(billForDir.items.map((it) => [it.id, it.tradeDirection]));
    let primarySum = new Prisma.Decimal(0);
    let offsetSum = new Prisma.Decimal(0);
    for (const a of allocs) {
      const dir = itemDir.get(a.billItemId);
      if (dir === billForDir.tradeDirection) primarySum = primarySum.plus(a.allocatedAmount);
      else offsetSum = offsetSum.plus(a.allocatedAmount);
    }
    expect(toMoneyStr(primarySum.minus(offsetSum))).toBe(debtBefore);
  });

  it('混向结算单：分笔 1000 + 689.96 后逐条结清', async () => {
    // 模拟用户调整应退行顺序：押金最后录入，分笔核销仍须先结押金。
    const refundLines = [...CHECKOUT_SETTLEMENT_LINES_CASE1].reverse().map((line) => ({
      ...line, feeName: `测试-勿用 ${line.level2Code}`,
    }));
    const { current, billId } = await checkoutMixedSettlementFixture('混向分笔', refundLines);
    await settleCheckoutBill(current.id, '1000.00');
    let bill = await reloadCheckoutBill(billId);
    expect(bill.billStatus).toBe('PARTIAL');
    expect(toMoneyStr(bill.debtAmount)).toBe('689.96');
    const firstItems = Object.fromEntries(
      bill.items.map((item) => [item.level2Code ?? item.id, toMoneyStr(item.realAmount)]),
    );
    expect(firstItems.deposit).toBe('600.00');
    expect(firstItems.rent).toBe('400.00');
    expect(firstItems.tenant_mgmt ?? '0.00').toBe('0.00');
    expect(firstItems.electricity_fee ?? '0.00').toBe('0.00');
    expect(firstItems.late_fee ?? '0.00').toBe('0.00');
    const penaltyItem = bill.items.find((item) => item.level2Code === 'late_fee');
    expect(penaltyItem).toBeDefined();
    const firstFlowAllocs = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.financeFlowAllocation.findMany({ where: { billId } }),
    );
    const penaltyAllocs = firstFlowAllocs.filter((a) => a.billItemId === penaltyItem!.id);
    expect(penaltyAllocs).toHaveLength(0);
    await assertBillFinanceInvariants(billId);
    await settleCheckoutBill(current.id, '689.96');
    bill = await reloadCheckoutBill(billId);
    expect(bill.billStatus).toBe('SETTLED');
    expect(toMoneyStr(bill.debtAmount)).toBe('0.00');
    for (const item of bill.items) {
      expect(toMoneyStr(item.realAmount)).toBe(toMoneyStr(item.amount));
    }
    await assertBillFinanceInvariants(billId);
  });

  it('金额核对3：欠款 200 -> -1489.96', async () => {
    const current = await insertTenantSeasonV2Fixture({ label: '核对3', withSeasonBill: true });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const billId = randomUUID();
      await tx.financeBill.create({
        data: {
          id: billId,
          companyId: DEMO_IDS.companyAlpha,
          billCode: `ZD-TC-DEBT-${billId.slice(0, 6)}`,
          storeId: current.storeId,
          housingId: current.housingId,
          roomId: current.roomId,
          contractId: current.id,
          sourceType: 'MANUAL_ENTRY',
          tradeDirection: 'RECEIVABLE',
          counterpartyType: 'TENANT',
          counterpartyName: current.name,
          propertyAddressSnapshot: '测试-勿用',
          billTerm: '欠租',
          tradeDate: new Date(`${CHECKOUT_DATE}T00:00:00.000Z`),
          receivableAmount: '200.00',
          realAmount: '0.00',
          debtAmount: '200.00',
          billStatus: 'PENDING',
          isBadDebt: false,
        },
      });
    });
    const seen = await tenantPreview(current.id, adminToken, withPrepaidElectricity({ penaltyAmount: '600.00' }));
    expect(seen.status).toBe(200);
    expectV2Display(previewOf(seen), '-1489.96');
    const done = await tenantCheckout(current.id, adminToken, current.version, { penaltyAmount: '600.00' });
    expect(done.status).toBe(200);
    await expectCheckoutSettlementBill(current.id, {
      direction: 'PAYABLE',
      amount: '1489.96',
      lines: CHECKOUT_SETTLEMENT_LINES_CASE3,
    });
  });

  it('金额核对4：退房日 2027-02-26 -> -648.00', async () => {
    const current = await insertTenantSeasonV2Fixture({ label: '核对4', withSeasonBill: true });
    const seen = await tenantPreview(current.id, adminToken, {
      actualCheckoutDate: PERIOD_END_CHECKOUT,
      ...withPrepaidElectricity(),
    });
    expect(seen.status).toBe(200);
    expectV2Display(previewOf(seen), '-648.00');
    const done = await tenantCheckout(current.id, adminToken, current.version, {
      actualCheckoutDate: PERIOD_END_CHECKOUT,
      prepaidElectricity: { quantity: '80.00', unitPrice: '0.60' },
      penaltyAmount: '0.00',
    });
    expect(done.status).toBe(200);
    await expectCheckoutSettlementBill(current.id, {
      direction: 'PAYABLE',
      amount: '648.00',
      lines: CHECKOUT_SETTLEMENT_LINES_CASE4,
    });
  });

  it('金额核对5：账期末违约 1000 -> +400 RECEIVABLE', async () => {
    const current = await insertTenantSeasonV2Fixture({ label: '核对5', withSeasonBill: true });
    const seen = await tenantPreview(current.id, adminToken, {
      actualCheckoutDate: PERIOD_END_CHECKOUT,
      penaltyAmount: '1000.00',
      prepaidElectricityQuantity: '0.00',
      prepaidElectricityUnitPrice: '0.00',
    });
    expect(seen.status).toBe(200);
    expectV2Display(previewOf(seen), '400.00');
    const done = await tenantCheckout(current.id, adminToken, current.version, {
      actualCheckoutDate: PERIOD_END_CHECKOUT,
      penaltyAmount: '1000.00',
      prepaidElectricity: { quantity: '0.00', unitPrice: '0.00' },
    });
    expect(done.status).toBe(200);
    await expectCheckoutSettlementBill(current.id, {
      direction: 'RECEIVABLE',
      amount: '400.00',
      lines: CHECKOUT_SETTLEMENT_LINES_CASE5,
    });
  });

  it('金额核对6：押金=违约 500 净额 0 无结算单', async () => {
    const current = await insertTenantSeasonV2Fixture({
      label: '核对6',
      depositMoney: '500.00',
      rentCollected: '0.00',
      mgmtCollected: '0.00',
      withSeasonBill: true,
    });
    const seen = await tenantPreview(
      current.id,
      adminToken,
      withPrepaidElectricity({
        penaltyAmount: '500.00',
        prepaidElectricityQuantity: '0.00',
        prepaidElectricityUnitPrice: '0.00',
      }),
    );
    expect(seen.status).toBe(200);
    expectV2Display(previewOf(seen), '0.00');
    const done = await tenantCheckout(current.id, adminToken, current.version, {
      penaltyAmount: '500.00',
      prepaidElectricity: { quantity: '0.00', unitPrice: '0.00' },
    });
    expect(done.status).toBe(200);
    expect(await settlementBills(current.id)).toEqual([]);
  });

  it('金额核对7：收款登记→退房→付款核销后结算单已结清', async () => {
    const current = await insertTenantSeasonV2Fixture({ label: '核对7', withSeasonBill: true });
    const done = await tenantCheckout(current.id, adminToken, current.version, {
      penaltyAmount: '0.00',
      prepaidElectricity: { quantity: '80.00', unitPrice: '0.60' },
      refundAccountNo: '6222021001113334444',
      refundBankName: '招商银行',
      refundAccountName: current.name,
    });
    expect(done.status).toBe(200);
    const room = await req('GET', `/api/v1/rooms/${current.roomId}`, { token: adminToken });
    expect(room.status).toBe(200);
    expect((room.json.data as { leaseState: string }).leaseState).toBe('VACANT');
    await expectCheckoutSettlementBill(current.id, {
      direction: 'PAYABLE',
      amount: '2289.96',
      lines: CHECKOUT_SETTLEMENT_LINES_CASE1,
    });
    await settleCheckoutBill(current.id, '2289.96');
    const bills = await settlementBills(current.id);
    expect(bills[0]?.billStatus).toBe('SETTLED');
    expect(toMoneyStr(bills[0]?.debtAmount ?? '0')).toBe('0.00');
    for (const item of bills[0]?.items ?? []) {
      expect(toMoneyStr(item.realAmount)).toBe(toMoneyStr(item.amount));
    }
    const maskedPreview = await tenantPreview(current.id, readOnlyToken, withPrepaidElectricity());
    expect(previewOf(maskedPreview).settlement?.settlementDisplayTotal).toBe(REDACTED_MONEY);
  });

  const issue251PreviewDate = '2026-11-15';
  const issue251PeriodEnd = '2026-11-30';

  function insertIssue251Fixture(label: string) {
    return insertTenantSeasonV2Fixture({
      label, periodStart: '2026-11-01', periodEnd: issue251PeriodEnd, paymentMethodCode: 'monthly',
      rentCollected: '300.00', depositMoney: '0.00', mgmtCollected: '0.00',
    });
  }

  it.each([
    { entry: '合同页 GET 试算后直接退房', audit: false, net: '85.00' },
    { entry: '房源页 POST 试算后提交审批并批准', audit: true, net: '80.00' },
  ])('#251 $entry：拦截失效手改行，保留仍适用的手改和新增行', async ({ audit, net }) => {
    await setTenantCheckoutGate(audit);
    try {
      const current = await insertIssue251Fixture(audit ? '#251 房源页' : '#251 合同页');
      const route = `/api/v1/contracts/${current.id}`;
      const adjustments = audit ? [{ label: '测试-勿用 房源页调整', direction: 'DEDUCT', amount: '5.00' }] : [];
      const trial = (actualCheckoutDate: string) => audit
        ? req('POST', `${route}/checkout-preview`, { token: adminToken, body: { actualCheckoutDate, adjustments } })
        : tenantPreview(current.id, adminToken, { actualCheckoutDate });

      const early = await trial(issue251PreviewDate);
      const lastDay = await trial(issue251PeriodEnd);
      expect(early.status).toBe(200);
      expect(lastDay.status).toBe(200);
      const baseline = previewOf(early);
      expect(baseline.previewBillLineKeys).toBe('remaining_rent');
      expect(baseline.settlement?.refundLines).toMatchObject([{ key: 'remaining_rent', amount: '150.00' }]);
      expect(previewOf(lastDay).settlement?.refundLines).toEqual([]);
      const { refundLines, deductLines } = baseline.settlement!;
      const editedRent = { ...refundLines[0], amount: '100.00', manuallyEdited: true };
      const query = new URLSearchParams({ previewBillLineKeys: baseline.previewBillLineKeys! });
      const submit = (actualCheckoutDate: string, settlementDeductLines: TenantCheckoutSettlementLineInput[]) =>
        req('POST', `${route}/checkout?${query}`, {
          token: adminToken,
          body: {
            actualCheckoutDate, checkoutTypeCode: 'normal_expire', checkoutNature: 'NORMAL', version: current.version,
            adjustments, settlementRefundLines: [editedRent], settlementDeductLines,
          },
        });
      const approvalWhere = { bizEntityId: current.id, bizScene: 'TENANT_CHECKOUT' } as const;
      const expectConflict = async (res: ApiResult, message: string) => {
        expect(res.status, JSON.stringify(res.json)).toBe(409);
        expect(res.json.error).toMatchObject({ code: 'CONFLICT', message });
        await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
          expect(await tx.contractTreaty.findUniqueOrThrow({ where: { id: current.id } })).toMatchObject({
            contractStatus: 'ACTIVE', version: current.version, checkoutAt: null,
          });
          expect(await tx.room.findUniqueOrThrow({ where: { id: current.roomId } })).toMatchObject({
            leaseState: 'LEASED', activeContractId: current.id, treatCheckOut: false,
          });
          expect(await tx.approvalInstance.count({ where: approvalWhere })).toBe(0);
        });
        expect(await settlementBills(current.id)).toEqual([]);
      };

      await expectConflict(
        await submit(issue251PeriodEnd, deductLines), '应退金额已变化，请重新试算后再提交退房',
      );
      await expectConflict(
        await submit(issue251PreviewDate, [
          ...deductLines, { key: 'penalty', feeName: '违约金', amount: '20.00', manuallyEdited: true },
        ]),
        '欠款已变化，请重新试算后再提交退房',
      );

      const customDeduct = { key: 'custom-deduct-1', feeName: '测试-勿用 新增扣款', amount: '15.00', manuallyEdited: true };
      const submitted = await submit(issue251PreviewDate, [...deductLines, customDeduct]);
      expect(submitted.status, JSON.stringify(submitted.json)).toBe(200);
      expect(previewOf(submitted).contractStatus).toBe(audit ? 'CHECKING_OUT' : 'SETTLED_CLOSED');
      if (audit) {
        const approval = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
          tx.approvalInstance.findFirstOrThrow({ where: approvalWhere }),
        );
        expect(approval.payloadSnapshot).toMatchObject({
          tenantV2Settlement: {
            refundLines: [editedRent], deductLines: [...deductLines, customDeduct], netRefundOrCollect: net,
          },
        });
        expect(await settlementBills(current.id)).toEqual([]);
        await approveTenantCheckout(current.id);
      }
      await expectCheckoutSettlementBill(current.id, {
        direction: 'PAYABLE',
        amount: net,
        lines: [
          { level1Code: '121', level2Code: 'rent', tradeDirection: 'PAYABLE', amount: '100.00' },
          { level1Code: '121', level2Code: 'deposit', tradeDirection: 'RECEIVABLE', amount: '15.00' },
          ...deductLines.map(({ amount }) => ({
            level1Code: '121', level2Code: 'deposit', tradeDirection: 'RECEIVABLE' as const, amount,
          })),
        ],
      });
    } finally {
      await setTenantCheckoutGate(false);
    }
  });

  it('#251 批准修复前已冻结失效系统行的申请会 409，保持待审', async () => {
    await setTenantCheckoutGate(true);
    try {
      const current = await insertIssue251Fixture('#251 历史待审');
      const trial = await tenantPreview(current.id, adminToken, { actualCheckoutDate: issue251PreviewDate });
      expect(trial.status).toBe(200);
      const editedRent = { ...previewOf(trial).settlement!.refundLines[0], amount: '100.00', manuallyEdited: true };
      const submitted = await req('POST', `/api/v1/contracts/${current.id}/checkout`, {
        token: adminToken,
        body: {
          actualCheckoutDate: issue251PreviewDate, checkoutTypeCode: 'normal_expire', version: current.version,
          settlementRefundLines: [editedRent],
        },
      });
      expect(submitted.status, JSON.stringify(submitted.json)).toBe(200);
      expect(previewOf(submitted).contractStatus).toBe('CHECKING_OUT');
      // 模拟修复前以最后一天提交、但仍冻结原租金行的审批快照。
      const approval = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        const saved = await tx.approvalInstance.findFirstOrThrow({
          where: { bizEntityId: current.id, bizScene: 'TENANT_CHECKOUT' },
        });
        return tx.approvalInstance.update({
          where: { id: saved.id },
          data: { payloadSnapshot: { ...(saved.payloadSnapshot as Prisma.JsonObject), actualCheckoutDate: issue251PeriodEnd } },
        });
      });
      const decision = await req('POST', `/api/v1/approvals/${approval.id}/decision`, {
        token: adminToken,
        body: { decision: 'APPROVE', version: approval.version },
      });
      expect(decision.status, JSON.stringify(decision.json)).toBe(409);
      expect(decision.json.error).toMatchObject({ code: 'CONFLICT', message: '应退金额已变化，请重新试算后再提交退房' });
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        expect(await tx.approvalInstance.findUniqueOrThrow({
          where: { id: approval.id }, include: { steps: true },
        })).toMatchObject({ auditStatus: 'PENDING', version: approval.version, steps: [] });
        expect(await tx.contractTreaty.findUniqueOrThrow({ where: { id: current.id } })).toMatchObject({
          contractStatus: 'CHECKING_OUT', version: current.version + 1, checkoutAt: null,
        });
      });
      expect(await settlementBills(current.id)).toEqual([]);
    } finally {
      await setTenantCheckoutGate(false);
    }
  });

  const issue252CheckoutDate = '2026-11-30';

  async function insertIssue252Fixture(businessType: 'WHOLE' | 'JOINT', subjectCode: 'rent' | 'deposit' = 'rent') {
    const current = await insertTenantSeasonV2Fixture({
      label: '测试-勿用 #252',
      businessType,
      periodStart: '2026-11-01',
      periodEnd: issue252CheckoutDate,
      contractEnd: '2026-12-31',
      paymentMethodCode: 'monthly',
      rentCollected: '100.00',
      mgmtCollected: '0.00',
      depositMoney: subjectCode === 'deposit' ? '50.00' : '0.00',
    });
    issue252OutboxIds.push(current.id, current.roomId);
    const bill = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const subject = await tx.feeSubject.findFirstOrThrow({ where: { groupCode: '121', subjectCode } });
      const periodStart = new Date('2026-12-01T00:00:00Z');
      return tx.financeBill.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          billCode: `ZD-TC-252-${current.id.slice(0, 8)}`,
          storeId: current.storeId,
          housingId: current.housingId,
          roomId: current.roomId,
          contractId: current.id,
          sourceType: 'CONTRACT_CYCLE',
          tradeDirection: 'RECEIVABLE',
          counterpartyType: 'TENANT',
          counterpartyName: current.name,
          propertyAddressSnapshot: '测试-勿用 #252',
          billTerm: subjectCode === 'rent' ? '2/2期' : '押金',
          billPeriodStart: periodStart,
          billPeriodEnd: new Date('2026-12-31T00:00:00Z'),
          tradeDate: periodStart,
          receivableAmount: '100.00',
          debtAmount: '100.00',
          items: {
            create: {
              companyId: DEMO_IDS.companyAlpha,
              billItemCode: `ZDMX-TC-252-${current.id.slice(0, 8)}`,
              feeSubjectId: subject.id,
              level1Code: subject.groupCode,
              level2Code: subject.subjectCode,
              tradeDirection: 'RECEIVABLE',
              itemTradeDate: periodStart,
              amount: '100.00',
            },
          },
        },
      });
    });
    issue252OutboxIds.push(bill.id);
    return { ...current, bill };
  }

  async function issue252Trial(contractId: string, entry: 'GET' | 'POST') {
    const result = entry === 'GET'
      ? await tenantPreview(contractId, adminToken, { actualCheckoutDate: issue252CheckoutDate })
      : await req('POST', `/api/v1/contracts/${contractId}/checkout-preview`, {
          token: adminToken, body: { actualCheckoutDate: issue252CheckoutDate, adjustments: [] },
        });
    expect(result.status, JSON.stringify(result.json)).toBe(200);
    const preview = previewOf(result);
    expect(preview.unpaidBillsTotal).toBe('0.00');
    return preview;
  }

  function submitIssue252(contractId: string, version: number, preview: PreviewData) {
    const query = new URLSearchParams({ previewBillLineKeys: preview.previewBillLineKeys! });
    return req('POST', `/api/v1/contracts/${contractId}/checkout?${query}`, {
      token: adminToken,
      body: {
        actualCheckoutDate: issue252CheckoutDate,
        checkoutTypeCode: 'normal_expire',
        version,
        settlementRefundLines: preview.settlement!.refundLines,
        settlementDeductLines: preview.settlement!.deductLines,
      },
    });
  }

  async function receiveIssue252Bill(bill: { id: string; version: number }) {
    const receipt = await req('POST', `/api/v1/finance/bills/${bill.id}/settle`, {
      token: adminToken,
      headers: { 'Idempotency-Key': `test-issue-252-${randomUUID()}` },
      body: {
        paymentMethodCode: 'cash',
        tradeAmount: '100.00',
        transactionAt: new Date().toISOString(),
        evidencePictureUrls: [],
        version: bill.version,
      },
    });
    expect(receipt.status, JSON.stringify(receipt.json)).toBe(200);
    const { id } = receipt.json.data as { id: string };
    flowIds.push(id);
    issue252OutboxIds.push(id);
    const settled = await reloadCheckoutBill(bill.id);
    expect(settled.billStatus).toBe('SETTLED');
    expect(toMoneyStr(settled.items[0]!.realAmount)).toBe('100.00');
  }

  async function issue252PendingApproval(contractId: string) {
    const approval = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.approvalInstance.findFirstOrThrow({
        where: { bizEntityId: contractId, bizScene: 'TENANT_CHECKOUT', auditStatus: 'PENDING' },
      }),
    );
    issue252OutboxIds.push(approval.id);
    return approval;
  }

  function decideIssue252(approval: { id: string; version: number }, decision: 'APPROVE' | 'REJECT') {
    return req('POST', `/api/v1/approvals/${approval.id}/decision`, {
      token: adminToken, body: { decision, version: approval.version },
    });
  }

  async function expectIssue252ApprovalConflict(
    approval: { id: string; version: number },
    contract: { id: string; roomId: string; version: number },
  ) {
    const decision = await decideIssue252(approval, 'APPROVE');
    expect(decision.status, JSON.stringify(decision.json)).toBe(409);
    expect(decision.json.error).toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('请重新试算') });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      expect(await tx.approvalInstance.findUniqueOrThrow({
        where: { id: approval.id }, include: { steps: true },
      })).toMatchObject({ auditStatus: 'PENDING', version: approval.version, steps: [] });
      expect(await tx.contractTreaty.findUniqueOrThrow({ where: { id: contract.id } })).toMatchObject({
        contractStatus: 'CHECKING_OUT', version: contract.version + 1, checkoutAt: null,
      });
      expect(await tx.room.findUniqueOrThrow({ where: { id: contract.roomId } })).toMatchObject({
        leaseState: 'LEASED', activeContractId: contract.id, treatCheckOut: true,
      });
    });
    expect(await settlementBills(contract.id)).toEqual([]);
  }

  it.each([
    { entry: 'GET', businessType: 'WHOLE', subjectCode: 'rent', before: '0.00', after: '100.00' },
    { entry: 'POST', businessType: 'JOINT', subjectCode: 'rent', before: '0.00', after: '100.00' },
    { entry: 'POST', businessType: 'JOINT', subjectCode: 'deposit', before: '50.00', after: '150.00' },
  ] as const)('#252 $businessType/$entry 待审期间核销 $subjectCode，驳回重提后多退 100.00', async ({
    entry, businessType, subjectCode, before, after,
  }) => {
    await setTenantCheckoutGate(true);
    try {
      const current = await insertIssue252Fixture(businessType, subjectCode);
      const original = await issue252Trial(current.id, entry);
      expect(original.settlement?.refundTotal).toBe(before);
      const submitted = await submitIssue252(current.id, current.version, original);
      expect(submitted.status, JSON.stringify(submitted.json)).toBe(200);
      expect(previewOf(submitted).contractStatus).toBe('CHECKING_OUT');
      const approval = await issue252PendingApproval(current.id);
      expect(approval.payloadSnapshot).toMatchObject({
        tenantV2RefundBaseline: expect.stringMatching(/^[a-f0-9]{64}$/),
        tenantV2Settlement: { refundTotal: before },
      });
      const detail = await req('GET', `/api/v1/approvals/${approval.id}`, { token: adminToken });
      expect(detail.status).toBe(200);
      expect(detail.json.data).toHaveProperty('payloadSnapshot.tenantV2Settlement.refundTotal', before);
      expect(detail.json.data).not.toHaveProperty('payloadSnapshot.tenantV2RefundBaseline');

      await receiveIssue252Bill(current.bill);
      await expectIssue252ApprovalConflict(approval, current);
      const rejected = await decideIssue252(approval, 'REJECT');
      expect(rejected.status, JSON.stringify(rejected.json)).toBe(200);
      const restored = await req('GET', `/api/v1/contracts/${current.id}`, { token: adminToken });
      expect(restored.status).toBe(200);
      expect(restored.json.data).toMatchObject({ contractStatus: 'ACTIVE', version: current.version + 2 });

      const fresh = await issue252Trial(current.id, entry);
      expect(fresh.settlement?.refundLines).toMatchObject([
        subjectCode === 'rent'
          ? { feeName: TENANT_CHECKOUT_FUTURE_REFUND.feeName, amount: '100.00' }
          : { key: 'deposit', amount: '150.00' },
      ]);
      expect(fresh.settlement?.netRefundOrCollect).toBe(after);
      const resubmitted = await submitIssue252(current.id, previewOf(restored).version!, fresh);
      expect(resubmitted.status, JSON.stringify(resubmitted.json)).toBe(200);
      const nextApproval = await issue252PendingApproval(current.id);
      const approved = await decideIssue252(nextApproval, 'APPROVE');
      expect(approved.status, JSON.stringify(approved.json)).toBe(200);
      await expectCheckoutSettlementBill(current.id, {
        direction: 'PAYABLE',
        amount: after,
        lines: [{ level1Code: '121', level2Code: 'deposit', tradeDirection: 'PAYABLE', amount: after }],
      });
    } finally {
      await setTenantCheckoutGate(false);
    }
  });

  it.each([
    { name: '新版待审且无新收款照常批准', legacy: false },
    { name: '旧待审有冻结结算但缺少退款基线时返回 409', legacy: true },
  ])('#252 $name', async ({ legacy }) => {
    await setTenantCheckoutGate(true);
    try {
      const current = await insertIssue252Fixture('WHOLE');
      const preview = await issue252Trial(current.id, 'GET');
      const submitted = await submitIssue252(current.id, current.version, preview);
      expect(submitted.status, JSON.stringify(submitted.json)).toBe(200);
      const approval = await issue252PendingApproval(current.id);
      if (legacy) {
        const snapshot = { ...(approval.payloadSnapshot as Prisma.JsonObject) };
        expect(snapshot).toMatchObject({ tenantV2Settlement: { refundTotal: '0.00', netRefundOrCollect: '0.00' } });
        delete snapshot.tenantV2RefundBaseline;
        await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.approvalInstance.update({
          where: { id: approval.id }, data: { payloadSnapshot: snapshot as Prisma.InputJsonObject },
        }));
        await expectIssue252ApprovalConflict(approval, current);
        expect((await reloadCheckoutBill(current.bill.id)).billStatus).toBe('PENDING');
      } else {
        const approved = await decideIssue252(approval, 'APPROVE');
        expect(approved.status, JSON.stringify(approved.json)).toBe(200);
        const closed = await req('GET', `/api/v1/contracts/${current.id}`, { token: adminToken });
        expect(closed.json.data).toMatchObject({ contractStatus: 'SETTLED_CLOSED' });
        expect((await reloadCheckoutBill(current.bill.id)).billStatus).toBe('CANCELLED');
        expect(await settlementBills(current.id)).toEqual([]);
      }
    } finally {
      await setTenantCheckoutGate(false);
    }
  });

  it.each([
    { entry: 'GET', businessType: 'WHOLE' },
    { entry: 'POST', businessType: 'JOINT' },
  ] as const)('#252 $businessType/$entry 直接退房：旧试算返回 409，重算后退未来账期实收 100.00', async ({
    entry, businessType,
  }) => {
    const current = await insertIssue252Fixture(businessType);
    const original = await issue252Trial(current.id, entry);
    expect(original.settlement?.refundLines).toEqual([]);
    await receiveIssue252Bill(current.bill);
    const stale = await submitIssue252(current.id, current.version, original);
    expect(stale.status, JSON.stringify(stale.json)).toBe(409);
    expect(stale.json.error).toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('请重新试算') });
    expect(await settlementBills(current.id)).toEqual([]);

    const fresh = await issue252Trial(current.id, entry);
    const done = await submitIssue252(current.id, current.version, fresh);
    expect(done.status, JSON.stringify(done.json)).toBe(200);
    expect(previewOf(done).contractStatus).toBe('SETTLED_CLOSED');
    await expectCheckoutSettlementBill(current.id, {
      direction: 'PAYABLE',
      amount: '100.00',
      lines: [{ level1Code: '121', level2Code: 'deposit', tradeDirection: 'PAYABLE', amount: '100.00' }],
    });
  });

  it('审批开：提交违约金600预存电后审批通过，结算单与提交预览逐行一致', async () => {
    await setTenantCheckoutGate(true);
    try {
      const current = await insertTenantSeasonV2Fixture({ label: '审批核对2', withSeasonBill: true });
      const preview = await tenantPreview(
        current.id,
        adminToken,
        withPrepaidElectricity({ penaltyAmount: '600.00' }),
      );
      expectV2Display(previewOf(preview), '-1689.96');
      const submitted = await tenantCheckout(current.id, adminToken, current.version, {
        penaltyAmount: '600.00',
        prepaidElectricity: { quantity: '80.00', unitPrice: '0.60' },
      });
      expect(submitted.status).toBe(200);
      expect((submitted.json as { data: { contractStatus: string } }).data.contractStatus).toBe('CHECKING_OUT');
      await approveTenantCheckout(current.id);
      await expectCheckoutSettlementBill(current.id, {
        direction: 'PAYABLE',
        amount: '1689.96',
        lines: CHECKOUT_SETTLEMENT_LINES_CASE2,
      });
    } finally {
      await restoreTenantCheckoutGate();
    }
  });

  it('审批开：提交后审批前新增欠款200，审批通过仍按提交冻结口径 2289.96', async () => {
    await setTenantCheckoutGate(true);
    try {
      const current = await insertTenantSeasonV2Fixture({ label: '审批冻结欠款', withSeasonBill: true });
      const preview = await tenantPreview(current.id, adminToken, withPrepaidElectricity());
      expectV2Display(previewOf(preview), '-2289.96');
      const submitted = await tenantCheckout(current.id, adminToken, current.version, { penaltyAmount: '0.00' });
      expect(submitted.status).toBe(200);
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        const billId = randomUUID();
        await tx.financeBill.create({
          data: {
            id: billId,
            companyId: DEMO_IDS.companyAlpha,
            billCode: `ZD-TC-DEBT-${billId.slice(0, 6)}`,
            storeId: current.storeId,
            housingId: current.housingId,
            roomId: current.roomId,
            contractId: current.id,
            sourceType: 'MANUAL_ENTRY',
            tradeDirection: 'RECEIVABLE',
            counterpartyType: 'TENANT',
            counterpartyName: current.name,
            propertyAddressSnapshot: '测试-勿用',
            billTerm: '欠租',
            tradeDate: new Date(`${CHECKOUT_DATE}T00:00:00.000Z`),
            receivableAmount: '200.00',
            realAmount: '0.00',
            debtAmount: '200.00',
            billStatus: 'PENDING',
            version: 1,
          },
        });
      });
      await approveTenantCheckout(current.id);
      await expectCheckoutSettlementBill(current.id, {
        direction: 'PAYABLE',
        amount: '2289.96',
        lines: CHECKOUT_SETTLEMENT_LINES_CASE1,
      });
      const debtBills = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        return tx.financeBill.findMany({
          where: {
            contractId: current.id,
            sourceType: 'MANUAL_ENTRY',
            deletedAt: null,
            billStatus: 'PENDING',
          },
        });
      });
      expect(debtBills).toHaveLength(1);
      expect(toMoneyStr(debtBills[0]!.debtAmount)).toBe('200.00');
    } finally {
      await restoreTenantCheckoutGate();
    }
  });

  const nonNegativeMoneyMsg = '金额不能为负数，请输入有效的非负数字（最多保留两位小数）';

  function expectNonNegativeValidation(res: ApiResult) {
    expect(res.status).toBe(400);
    const err = (res.json as { error?: { code?: string; message?: string } }).error;
    expect(err?.code).toBe('VALIDATION_ERROR');
    expect(String(err?.message)).toContain(nonNegativeMoneyMsg);
  }

  it('checkout 行金额为负数：400 VALIDATION_ERROR', async () => {
    const current = await insertTenantSeasonV2Fixture({ label: '负数行', withSeasonBill: true });
    const bad = await tenantCheckout(current.id, adminToken, current.version, {
      penaltyAmount: '0.00',
      settlementRefundLines: [
        { feeName: '押金', amount: '600.00', level1Code: '121', level2Code: 'deposit' },
        { feeName: '测试-勿用负数', amount: '-100.00', level1Code: '121', level2Code: 'rent' },
      ],
    });
    expectNonNegativeValidation(bad);
  });

  it('checkout penaltyAmount 为负数：400 VALIDATION_ERROR', async () => {
    const current = await insertTenantSeasonV2Fixture({ label: '负数违约金', withSeasonBill: true });
    expectNonNegativeValidation(
      await tenantCheckout(current.id, adminToken, current.version, { penaltyAmount: '-1.00' }),
    );
  });

  it('checkout energyDeductTotal 为负数：400 VALIDATION_ERROR', async () => {
    const current = await insertTenantSeasonV2Fixture({ label: '负数能源', withSeasonBill: true });
    expectNonNegativeValidation(
      await tenantCheckout(current.id, adminToken, current.version, { energyDeductTotal: '-1.00' }),
    );
  });

  it('checkout 预存电数量/单价为负数：400 VALIDATION_ERROR', async () => {
    const current = await insertTenantSeasonV2Fixture({ label: '负数预存电', withSeasonBill: true });
    expectNonNegativeValidation(
      await tenantCheckout(current.id, adminToken, current.version, {
        prepaidElectricity: { quantity: '-1.00', unitPrice: '0.60' },
      }),
    );
    expectNonNegativeValidation(
      await tenantCheckout(current.id, adminToken, current.version, {
        prepaidElectricity: { quantity: '1.00', unitPrice: '-0.01' },
      }),
    );
  });

  it('checkout adjustments.amount 为负数：400 VALIDATION_ERROR', async () => {
    const current = await insertTenantSeasonV2Fixture({ label: '负数调整', withSeasonBill: true });
    expectNonNegativeValidation(
      await tenantCheckout(current.id, adminToken, current.version, {
        adjustments: [{ feeName: '测试', amount: '-1.00', tradeDirection: 'RECEIVABLE' }],
      }),
    );
  });

  it('checkout-preview query penaltyAmount 为负数：400 VALIDATION_ERROR', async () => {
    const current = await insertTenantSeasonV2Fixture({ label: '负数预览', withSeasonBill: true });
    const bad = await tenantPreviewHttp(current.id, adminToken, {
      actualCheckoutDate: CHECKOUT_DATE,
      penaltyAmount: '-1.00',
    });
    expectNonNegativeValidation(bad);
  });

  it('RC-12a API：01-10 月付提前退房 preview -5032.26', async () => {
    const current = await insertTenantSeasonV2Fixture({
      label: 'RC12a',
      depositMoney: '3000.00',
      rentCollected: '3000.00',
      mgmtCollected: '0.00',
      periodStart: '2026-03-01',
      periodEnd: '2026-03-31',
      paymentMethodCode: 'monthly',
    });
    const seen = await tenantPreview(current.id, adminToken, { actualCheckoutDate: '2026-03-10' });
    expect(seen.status).toBe(200);
    expectV2Display(previewOf(seen), '-5032.26');
  });

  it('RC-12c API：12-31 自然到期 preview -3000.00', async () => {
    const current = await insertTenantSeasonV2Fixture({
      label: 'RC12c',
      depositMoney: '3000.00',
      rentCollected: '3000.00',
      mgmtCollected: '0.00',
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
    });
    const seen = await tenantPreview(current.id, adminToken, { actualCheckoutDate: '2026-12-31' });
    expect(seen.status).toBe(200);
    expectV2Display(previewOf(seen), '-3000.00');
  });

  it('RC-12d API：01-16 中途退房 preview -4451.61', async () => {
    const current = await insertTenantSeasonV2Fixture({
      label: 'RC12d',
      depositMoney: '3000.00',
      rentCollected: '3000.00',
      mgmtCollected: '0.00',
      periodStart: '2026-01-01',
      periodEnd: '2026-01-31',
    });
    const seen = await tenantPreview(current.id, adminToken, { actualCheckoutDate: '2026-01-16' });
    expect(seen.status).toBe(200);
    expectV2Display(previewOf(seen), '-4451.61');
  });

});

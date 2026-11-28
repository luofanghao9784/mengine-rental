import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AUTH_CODES, buildDefaultCompanyCoreFieldConfig, buildDefaultPositionCorePermissions } from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import {
  REDACTED_MONEY,
  encryptPii,
  hashPassword,
  hmacBlindIndex,
  maskPhone,
  toMoneyStr,
  type FieldRedactionActor,
} from '@mengine/domain-rules';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import {
  computeCheckoutDebtSum,
  redactCheckoutPreviewForActor,
  resolveCheckoutSettlementDirection,
} from '../src/modules/contract/checkout-finalizer';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

/**
 * 验收口径：docs/qft-replica/acceptance/batch3-landlord-checkout.md
 * 手算期望值写死。月租 1000.00，开始日与退房日都是 2026-01-01，折算租金 0.00。
 */

function requireE2ESeedPassword(): string {
  const value = process.env.E2E_SEED_PASSWORD;
  if (!value) {
    throw new Error('E2E_SEED_PASSWORD must be set for landlord-checkout-direction.spec.ts');
  }
  return value;
}

const SEED_PASSWORD = requireE2ESeedPassword();
const CHECKOUT_DATE = '2026-01-01';
const CLEAN_DEPOSIT = '2000.00';
const CLEAN_NET = '2000.00';

type MoneyMode = 'all' | 'none' | 'tenant-only' | 'landlord-rent-only';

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
  payloadSnapshot?: Record<string, unknown>;
  items?: BillRow[];
};

type BillRow = {
  id: string;
  contractId: string | null;
  sourceType: string;
  tradeDirection: string;
  receivableAmount: string;
  debtAmount: string;
  isBadDebt: boolean;
  counterpartyName?: string;
};

type ApiResult = {
  status: number;
  json: {
    data?: PreviewData | BillRow[];
    error?: { message?: string };
  };
};

function previewOf(result: ApiResult): PreviewData {
  if (!result.json.data || Array.isArray(result.json.data)) {
    throw new Error(`退房预览响应不是对象，状态 ${result.status}`);
  }
  return result.json.data;
}

function billRowsOf(result: ApiResult): BillRow[] {
  if (Array.isArray(result.json.data)) return result.json.data;
  return result.json.data?.items ?? [];
}

function expectPreviewAmounts(
  preview: PreviewData,
  expected: {
    depositHeld: string;
    proratedRentAmount: string;
    unpaidBillsTotal: string;
    extraDeductTotal: string;
    extraRefundTotal: string;
    netRefundOrCollect: string;
    settlementDirection: string;
  },
) {
  expect(preview.depositHeld).toBe(expected.depositHeld);
  expect(preview.proratedRentAmount).toBe(expected.proratedRentAmount);
  expect(preview.unpaidBillsTotal).toBe(expected.unpaidBillsTotal);
  expect(preview.extraDeductTotal).toBe(expected.extraDeductTotal);
  expect(preview.extraRefundTotal).toBe(expected.extraRefundTotal);
  expect(preview.netRefundOrCollect).toBe(expected.netRefundOrCollect);
  expect(preview.settlementDirection).toBe(expected.settlementDirection);
}

const CLEAN_LANDLORD = {
  depositHeld: CLEAN_DEPOSIT,
  proratedRentAmount: '0.00',
  unpaidBillsTotal: '0.00',
  extraDeductTotal: '0.00',
  extraRefundTotal: '0.00',
  netRefundOrCollect: CLEAN_NET,
  settlementDirection: 'COLLECT_FROM_COUNTERPARTY',
};

describe('房东退房欠款与结算方向纯函数', () => {
  it('租客只累计应收，房东只累计应付', () => {
    const mixed = [
      { tradeDirection: 'RECEIVABLE', debtAmount: '100.10' },
      { tradeDirection: 'RECEIVABLE', debtAmount: '200.20' },
      { tradeDirection: 'PAYABLE', debtAmount: '999.00' },
    ];
    expect(computeCheckoutDebtSum(mixed, 'TENANT_RECEIVABLE')).toBe('300.30');
    expect(computeCheckoutDebtSum(mixed, 'LANDLORD_PAYABLE')).toBe('999.00');

    const landlordMixed = [
      { tradeDirection: 'PAYABLE', debtAmount: '100.10' },
      { tradeDirection: 'PAYABLE', debtAmount: '200.20' },
      { tradeDirection: 'RECEIVABLE', debtAmount: '999.00' },
    ];
    expect(computeCheckoutDebtSum(landlordMixed, 'LANDLORD_PAYABLE')).toBe('300.30');
    expect(computeCheckoutDebtSum(landlordMixed, 'TENANT_RECEIVABLE')).toBe('999.00');
    expect(computeCheckoutDebtSum([], 'LANDLORD_PAYABLE')).toBe('0.00');
    expect(computeCheckoutDebtSum([], 'TENANT_RECEIVABLE')).toBe('0.00');
  });

  it('押金未付的房东首期账单只把未付租金计入欠款', () => {
    const unpaidDepositFirstCycle = {
      tradeDirection: 'PAYABLE',
      debtAmount: '13000.00',
      sourceType: 'CONTRACT_CYCLE',
      items: [
        { level1Code: '102', level2Code: 'landlord_rent', amount: '1000.00', realAmount: '0.00' },
        { level1Code: '121', level2Code: 'deposit', amount: '12000.00', realAmount: '0.00' },
      ],
    };
    expect(computeCheckoutDebtSum([unpaidDepositFirstCycle], 'LANDLORD_PAYABLE')).toBe('1000.00');
    expect(computeCheckoutDebtSum([unpaidDepositFirstCycle], 'TENANT_RECEIVABLE')).toBe('0.00');

    const depositPaid = {
      ...unpaidDepositFirstCycle,
      debtAmount: '1000.00',
      items: [
        { level1Code: '102', level2Code: 'landlord_rent', amount: '1000.00', realAmount: '0.00' },
        { level1Code: '121', level2Code: 'deposit', amount: '12000.00', realAmount: '12000.00' },
      ],
    };
    expect(computeCheckoutDebtSum([depositPaid], 'LANDLORD_PAYABLE')).toBe('1000.00');

    const onlyDepositUnpaid = {
      tradeDirection: 'PAYABLE',
      debtAmount: '12000.00',
      sourceType: 'CONTRACT_CYCLE',
      items: [{ level1Code: '121', level2Code: 'deposit', amount: '12000.00', realAmount: '0.00' }],
    };
    expect(computeCheckoutDebtSum([onlyDepositUnpaid], 'LANDLORD_PAYABLE')).toBe('0.00');

    const tenantUnpaidDeposit = {
      tradeDirection: 'RECEIVABLE',
      debtAmount: '13000.00',
      sourceType: 'CONTRACT_CYCLE',
      items: [
        { level1Code: '121', level2Code: 'rent', amount: '1000.00', realAmount: '0.00' },
        { level1Code: '121', level2Code: 'deposit', amount: '12000.00', realAmount: '0.00' },
      ],
    };
    expect(computeCheckoutDebtSum([tenantUnpaidDeposit], 'TENANT_RECEIVABLE')).toBe('13000.00');
  });

  it('结算方向按合同类型和净额正零负决定，不改净额符号', () => {
    const rows: Array<[
      'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE',
      string,
      'PAY_TO_COUNTERPARTY' | 'COLLECT_FROM_COUNTERPARTY' | 'NONE',
      'PAYABLE' | 'RECEIVABLE' | null,
    ]> = [
      ['TENANT_RECEIVABLE', '1300.00', 'PAY_TO_COUNTERPARTY', 'PAYABLE'],
      ['TENANT_RECEIVABLE', '0.00', 'NONE', null],
      ['TENANT_RECEIVABLE', '-300.00', 'COLLECT_FROM_COUNTERPARTY', 'RECEIVABLE'],
      ['LANDLORD_PAYABLE', '2000.00', 'COLLECT_FROM_COUNTERPARTY', 'RECEIVABLE'],
      ['LANDLORD_PAYABLE', '0.00', 'NONE', null],
      ['LANDLORD_PAYABLE', '-300.00', 'PAY_TO_COUNTERPARTY', 'PAYABLE'],
    ];
    for (const [rentType, net, settlementDirection, tradeDirection] of rows) {
      expect(resolveCheckoutSettlementDirection(net, rentType)).toEqual({
        settlementDirection,
        tradeDirection,
      });
    }
  });

  it('任一行不可见时合计与净额整笔遮蔽，可见时不把对向账单重新加总', () => {
    const company = buildDefaultCompanyCoreFieldConfig();
    const position = buildDefaultPositionCorePermissions(false);
    for (const biz of ['WHOLE', 'JOINT', 'CENTRALIZED'] as const) {
      position[biz].landlordFields.purchasePrice = true;
      position[biz].landlordFields.houseDeposit = false;
      position[biz].creatorSelfBypass = false;
      position[biz].salesmanSelfBypass = false;
      position[biz].butlerSelfBypass = false;
    }
    const partialActor: FieldRedactionActor = {
      isSuperManager: false,
      fieldFlags: {
        viewHouseJoePrice: true,
        viewHouseDepositMoney: false,
        viewLeasePrice: false,
        viewTenantsDepositMoney: false,
      },
      companyCoreConfig: company,
      positionCorePerms: position,
    };
    const hidden = redactCheckoutPreviewForActor({
      actor: partialActor,
      rentType: 'LANDLORD_PAYABLE',
      businessType: 'WHOLE',
      preview: {
        depositHeld: '2000.00',
        proratedRentAmount: '0.00',
        unpaidBillsTotal: '400.00',
        extraDeductTotal: '0.00',
        extraRefundTotal: '0.00',
        netRefundOrCollect: '1600.00',
      },
      unpaidBills: [
        {
          id: 'bill-first',
          billCode: 'B1',
          billTerm: '1/12期',
          sourceType: 'CONTRACT_CYCLE',
          tradeDirection: 'PAYABLE',
          debtAmount: '100.00',
          tradeDate: '2026-01-01',
        },
        {
          id: 'bill-second',
          billCode: 'B2',
          billTerm: '2/12期',
          sourceType: 'CONTRACT_CYCLE',
          tradeDirection: 'PAYABLE',
          debtAmount: '300.00',
          tradeDate: '2026-02-01',
        },
      ],
    });
    expect(hidden.preview.depositHeld).toBe(REDACTED_MONEY);
    expect(hidden.preview.proratedRentAmount).toBe('0.00');
    expect(hidden.preview.unpaidBillsTotal).toBe(REDACTED_MONEY);
    expect(hidden.preview.extraDeductTotal).toBe(REDACTED_MONEY);
    expect(hidden.preview.extraRefundTotal).toBe(REDACTED_MONEY);
    expect(hidden.preview.netRefundOrCollect).toBe(REDACTED_MONEY);
    expect(hidden.preview.unpaidBillsTotal).not.toBe('300.00');
    expect(hidden.preview.unpaidBillsTotal).not.toBe('400.00');
    expect(hidden.preview.netRefundOrCollect).not.toBe('1600.00');
    expect(hidden.preview.netRefundOrCollect).not.toBe('1700.00');
    expect(hidden.unpaidBills[0]?.debtAmount).toBe(REDACTED_MONEY);
    expect(hidden.unpaidBills[1]?.debtAmount).toBe('300.00');

    const open = redactCheckoutPreviewForActor({
      actor: { ...partialActor, isSuperManager: true },
      rentType: 'LANDLORD_PAYABLE',
      businessType: 'WHOLE',
      preview: {
        depositHeld: '2000.00',
        proratedRentAmount: '0.00',
        unpaidBillsTotal: '300.00',
        extraDeductTotal: '0.00',
        extraRefundTotal: '0.00',
        netRefundOrCollect: '1700.00',
      },
      unpaidBills: [
        {
          id: 'payable',
          billCode: 'P',
          billTerm: '租金',
          sourceType: 'MANUAL_ENTRY',
          tradeDirection: 'PAYABLE',
          debtAmount: '300.00',
          tradeDate: '2026-01-01',
        },
        {
          id: 'receivable',
          billCode: 'R',
          billTerm: '对向',
          sourceType: 'MANUAL_ENTRY',
          tradeDirection: 'RECEIVABLE',
          debtAmount: '999.00',
          tradeDate: '2026-01-01',
        },
      ],
    });
    expect(open.preview.unpaidBillsTotal).toBe('300.00');
    expect(open.preview.netRefundOrCollect).toBe('1700.00');
    expect(open.unpaidBills.map((bill) => bill.debtAmount)).toEqual(['300.00', '999.00']);

    const noAmount: FieldRedactionActor = {
      isSuperManager: false,
      fieldFlags: {},
      companyCoreConfig: company,
      positionCorePerms: buildDefaultPositionCorePermissions(false),
    };
    const maskedZero = redactCheckoutPreviewForActor({
      actor: noAmount,
      rentType: 'LANDLORD_PAYABLE',
      businessType: 'WHOLE',
      preview: {
        depositHeld: '0.00',
        proratedRentAmount: '0.00',
        unpaidBillsTotal: '0.00',
        extraDeductTotal: '0.00',
        extraRefundTotal: '0.00',
        netRefundOrCollect: '0.00',
      },
      unpaidBills: [],
    });
    expect(maskedZero.preview.depositHeld).toBe(REDACTED_MONEY);
    expect(maskedZero.preview.proratedRentAmount).toBe(REDACTED_MONEY);
    expect(maskedZero.preview.unpaidBillsTotal).toBe(REDACTED_MONEY);
    expect(maskedZero.preview.netRefundOrCollect).toBe(REDACTED_MONEY);
  });
});

describe('房东退房结算方向与权限', () => {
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
  let partialToken = '';
  let noCheckoutToken = '';
  let otherStoreToken = '';
  let sharedPudongId = '';
  let sharedXuhuiId = '';
  let salesmanContractId = '';
  let readOnlyContractId = '';
  let asymmetricTenantId = '';
  let asymmetricLandlordId = '';
  let partialContractId = '';
  const contractIds: string[] = [];
  const housingIds: string[] = [];
  const positionIds: string[] = [];
  const userIds: string[] = [];
  const memberIds: string[] = [];
  let phoneSeq = 1000;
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

  async function req(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    opts?: { token?: string; body?: unknown },
  ): Promise<ApiResult> {
    const res = await app.inject({
      method,
      url,
      headers: {
        ...(opts?.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts?.body ? { 'content-type': 'application/json' } : {}),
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
  }): Promise<{ token: string; memberId: string }> {
    staffSeq += 1;
    const flags = moneyFlags(input.money);
    const slice = coreSlice(input.money);
    const pos = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `LC-${input.code}-${staffSeq}`,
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
          viewIdCard: false,
          viewAccountNumber: false,
          viewTransferBank: false,
          viewTransferAccounts: false,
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
    const username = `lc-${input.code}-${staffSeq}@demo.local`;
    await tenantPrisma.runtime.userAccount.create({
      data: {
        id: userId,
        username,
        realName: input.displayName,
        phoneEncrypted: `enc-${userId}`,
        phoneHash: `ph-${userId}`,
        phoneMasked: '138****0000',
        passwordHash: hashPassword(SEED_PASSWORD),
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
          userNumber: `LC-${input.code}-${staffSeq}`,
          departmentId: input.departmentId,
          storeId: input.storeId,
          positionId,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: username, password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.status).toBe(200);
    return { token: previewOf(login).tokens?.accessToken as string, memberId };
  }

  async function insertHousing(memberId: string): Promise<string> {
    const id = randomUUID();
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.housing.create({
        data: {
          id,
          companyId: DEMO_IDS.companyAlpha,
          storeId: DEMO_IDS.storePudong,
          groupId: DEMO_IDS.groupPudongB,
          communityId: DEMO_IDS.communityAlpha1,
          businessType: 'WHOLE',
          houseCode: `FY-LC-${id.slice(0, 8)}`,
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

  async function insertContract(input: {
    label: string;
    rentType: 'LANDLORD_PAYABLE' | 'TENANT_RECEIVABLE';
    deposit: string;
    housingId: string;
    storeId: string;
    memberId?: string | null;
    status?: 'ACTIVE' | 'SETTLED_CLOSED';
    lifecycleVersion?: 1 | 2;
  }): Promise<{ id: string; version: number; name: string }> {
    const id = randomUUID();
    const phone = nextPhone();
    const name = `测试-勿用 张三-${input.label}`;
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.contractTreaty.create({
        data: {
          id,
          companyId: DEMO_IDS.companyAlpha,
          contractNo: `HT-LC-${id.slice(0, 8)}`,
          rentType: input.rentType,
          businessType: 'WHOLE',
          contractType: 'PAPER_ARCHIVE',
          contractNature: 'NEW_SIGN',
          storeId: input.storeId,
          housingId: input.housingId,
          signStatus: 'SIGNED',
          contractStatus: input.status ?? 'ACTIVE',
          lifecycleVersion: input.lifecycleVersion ?? 1,
          propertyAddressSnapshot: '测试-勿用 示例小区A',
          houseCodeSnapshot: `FY-LC-${id.slice(0, 8)}`,
          counterpartyNameSnapshot: name,
          counterpartyPhoneEncrypted: encryptPii(phone),
          counterpartyPhoneHash: hmacBlindIndex(phone),
          counterpartyPhoneMasked: maskPhone(phone),
          contractStart: new Date('2026-01-01T00:00:00.000Z'),
          contractEnd: new Date('2026-12-31T00:00:00.000Z'),
          rentPrice: '1000.00',
          depositMoney: input.deposit,
          salesmanMemberId: input.memberId ?? null,
          helperMemberId: input.memberId ?? null,
          housekeeperMemberId: input.memberId ?? null,
          creatorMemberId: input.memberId ?? null,
          internalRemark: '测试-勿用',
        },
      });
    });
    contractIds.push(id);
    return { id, version: 1, name };
  }

  async function insertBill(input: {
    contractId: string;
    housingId: string;
    storeId: string;
    direction: 'PAYABLE' | 'RECEIVABLE';
    amount: string;
    name: string;
    sourceType?: 'MANUAL_ENTRY' | 'CONTRACT_CYCLE' | 'CHECKOUT_SETTLEMENT' | 'DEPOSIT_EARNEST';
    billTerm?: string;
    items?: Array<{ level1Code: string; level2Code: string; amount: string; realAmount: string }>;
  }): Promise<string> {
    const id = randomUUID();
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.financeBill.create({
        data: {
          id,
          companyId: DEMO_IDS.companyAlpha,
          billCode: `ZD-LC-${id.slice(0, 8)}`,
          storeId: input.storeId,
          housingId: input.housingId,
          contractId: input.contractId,
          sourceType: input.sourceType ?? 'MANUAL_ENTRY',
          tradeDirection: input.direction,
          counterpartyType: input.direction === 'PAYABLE' ? 'LANDLORD' : 'TENANT',
          counterpartyName: input.name,
          propertyAddressSnapshot: '测试-勿用 示例小区A',
          billTerm: input.billTerm ?? '未结',
          billPeriodStart: new Date('2026-01-01T00:00:00.000Z'),
          tradeDate: new Date('2026-01-01T00:00:00.000Z'),
          receivableAmount: input.amount,
          realAmount: '0.00',
          debtAmount: input.amount,
          billStatus: 'PENDING',
          isBadDebt: false,
        },
      });
      for (const item of input.items ?? []) {
        const subject =
          (await tx.feeSubject.findFirst({
            where: { companyId: DEMO_IDS.companyAlpha, groupCode: item.level1Code, subjectCode: item.level2Code },
          })) ??
          (await tx.feeSubject.findFirst({
            where: { companyId: DEMO_IDS.companyAlpha, groupCode: item.level1Code },
          }));
        if (!subject) {
          throw new Error(`测试夹具缺少费用科目 ${item.level1Code}/${item.level2Code}`);
        }
        await tx.financeBillItem.create({
          data: {
            companyId: DEMO_IDS.companyAlpha,
            billId: id,
            billItemCode: `ZDMX-LC-${randomUUID().slice(0, 8).toUpperCase()}`,
            feeSubjectId: subject.id,
            level1Code: item.level1Code,
            level2Code: item.level2Code,
            tradeDirection: input.direction,
            itemTradeDate: new Date('2026-01-01T00:00:00.000Z'),
            amount: item.amount,
            realAmount: item.realAmount,
            costBearingParty: input.direction === 'PAYABLE' ? 'COMPANY' : 'TENANT',
          },
        });
      }
    });
    return id;
  }

  async function preview(contractId: string, token: string): Promise<ApiResult> {
    return req(
      'GET',
      `/api/v1/contracts/${contractId}/checkout-preview?actualCheckoutDate=${CHECKOUT_DATE}`,
      { token },
    );
  }

  async function checkout(
    contractId: string,
    token: string,
    version: number,
    adjustments: Array<{ label: string; direction: 'DEDUCT' | 'REFUND'; amount: string }> = [],
  ): Promise<ApiResult> {
    return req('POST', `/api/v1/contracts/${contractId}/checkout`, {
      token,
      body: {
        actualCheckoutDate: CHECKOUT_DATE,
        checkoutTypeCode: 'normal_expire',
        adjustments,
        version,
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

  async function withCheckoutGate(flag: 'landlordCheckout' | 'tenantCheckout', fn: () => Promise<void>) {
    const existing = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      return tx.businessRuleConfig.findUnique({ where: gateWhere });
    });
    const previous = existing?.rulePayload ?? null;
    const base =
      previous && typeof previous === 'object' && !Array.isArray(previous)
        ? { ...(previous as Record<string, unknown>) }
        : {};
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      if (existing) {
        await tx.businessRuleConfig.update({
          where: gateWhere,
          data: { rulePayload: { ...base, [flag]: true } as Prisma.InputJsonValue },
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
          rulePayload: { [flag]: true },
        },
      });
    });
    try {
      await fn();
    } finally {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        if (!existing) {
          await tx.businessRuleConfig.deleteMany({
            where: {
              companyId: DEMO_IDS.companyAlpha,
              scopeType: 'COMPANY',
              scopeId: DEMO_IDS.companyAlpha,
              ruleDomain: 'AUDIT_GATE',
              ruleKey: 'contract_gates',
            },
          });
          return;
        }
        await tx.businessRuleConfig.update({
          where: gateWhere,
          data: { rulePayload: previous ?? {} },
        });
      });
    }
  }

  async function approve(contractId: string, scene: 'LANDLORD_CHECKOUT' | 'TENANT_CHECKOUT') {
    const approval = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      return tx.approvalInstance.findFirst({
        where: { bizEntityId: contractId, bizScene: scene, auditStatus: 'PENDING' },
        orderBy: { submittedAt: 'desc' },
      });
    });
    expect(approval?.bizScene).toBe(scene);
    const detail = await req('GET', `/api/v1/approvals/${approval?.id}`, { token: adminToken });
    expect(detail.status).toBe(200);
    const snapshot = previewOf(detail).payloadSnapshot ?? {};
    expect(snapshot).not.toHaveProperty('settlementDirection');
    const snapPreview = snapshot.preview as Record<string, unknown>;
    expect(snapPreview).not.toHaveProperty('settlementDirection');
    const decision = await req('POST', `/api/v1/approvals/${approval?.id}/decision`, {
      token: adminToken,
      body: { decision: 'APPROVE', version: previewOf(detail).version },
    });
    expect(decision.status).toBe(200);
    return snapPreview;
  }

  function expectSettlement(
    bills: Awaited<ReturnType<typeof settlementBills>>,
    expected: { direction: 'PAYABLE' | 'RECEIVABLE'; amount: string; bearer: 'COMPANY' | 'LANDLORD' | 'TENANT' },
  ) {
    expect(bills).toHaveLength(1);
    const bill = bills[0];
    expect(bill?.tradeDirection).toBe(expected.direction);
    expect(bill ? toMoneyStr(bill.receivableAmount) : '').toBe(expected.amount);
    expect(bill ? toMoneyStr(bill.debtAmount) : '').toBe(expected.amount);
    expect(bill?.isBadDebt).toBe(false);
    expect(bill?.items).toHaveLength(1);
    expect(bill?.items[0]?.tradeDirection).toBe(expected.direction);
    expect(bill?.items[0]?.costBearingParty).toBe(expected.bearer);
    expect(bill?.items[0] ? toMoneyStr(bill.items[0].amount) : '').toBe(expected.amount);
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    tenantPrisma = app.get(TenantPrismaService);

    const adminLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(adminLogin.status).toBe(200);
    adminToken = previewOf(adminLogin).tokens?.accessToken as string;
    const companyScope = await switchContext(adminToken, { mode: 'COMPANY' });
    expect(companyScope.status).toBe(200);

    const betaLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyBeta },
    });
    expect(betaLogin.status).toBe(200);
    betaToken = previewOf(betaLogin).tokens?.accessToken as string;

    const gate = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      return tx.businessRuleConfig.findUnique({ where: gateWhere });
    });
    originalGateExisted = Boolean(gate);
    originalGatePayload = gate?.rulePayload ?? null;

    const checkoutCodes = [AUTH_CODES.CONTRACT_TREATY_CHECKOUT, AUTH_CODES.FINANCE_BILL_VIEW];
    const finance = await createStaff({
      code: 'R2',
      dataRange: 'COMPANY',
      authCodes: checkoutCodes,
      money: 'all',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaFinance,
      displayName: '测试-勿用 财务',
    });
    financeToken = finance.token;
    const manager = await createStaff({
      code: 'R3',
      dataRange: 'STORE',
      authCodes: checkoutCodes,
      money: 'all',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 店长',
    });
    managerToken = manager.token;
    const salesman = await createStaff({
      code: 'R4',
      dataRange: 'SELF',
      authCodes: [AUTH_CODES.CONTRACT_TREATY_CHECKOUT],
      money: 'none',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 业务员',
    });
    salesmanToken = salesman.token;
    salesmanMemberId = salesman.memberId;
    const readOnly = await createStaff({
      code: 'R6',
      dataRange: 'STORE',
      authCodes: [AUTH_CODES.CONTRACT_TREATY_CHECKOUT],
      money: 'none',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 只读',
    });
    readOnlyToken = readOnly.token;
    const asymmetric = await createStaff({
      code: 'ASY',
      dataRange: 'STORE',
      authCodes: [AUTH_CODES.CONTRACT_TREATY_CHECKOUT],
      money: 'tenant-only',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 不对称',
    });
    asymmetricToken = asymmetric.token;
    const partial = await createStaff({
      code: 'PART',
      dataRange: 'STORE',
      authCodes: [AUTH_CODES.CONTRACT_TREATY_CHECKOUT],
      money: 'landlord-rent-only',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 部分金额',
    });
    partialToken = partial.token;
    const noCheckout = await createStaff({
      code: 'R7',
      dataRange: 'STORE',
      authCodes: [AUTH_CODES.FINANCE_BILL_VIEW],
      money: 'all',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 无退房',
    });
    noCheckoutToken = noCheckout.token;
    const otherStore = await createStaff({
      code: 'R8',
      dataRange: 'STORE',
      authCodes: checkoutCodes,
      money: 'all',
      storeId: DEMO_IDS.storeXuhui,
      departmentId: DEMO_IDS.deptAlphaXuhui,
      displayName: '测试-勿用 他店',
    });
    otherStoreToken = otherStore.token;

    const pudong = await insertContract({
      label: '浦东共读',
      rentType: 'LANDLORD_PAYABLE',
      deposit: CLEAN_DEPOSIT,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
    });
    sharedPudongId = pudong.id;
    const xuhui = await insertContract({
      label: '徐汇共读',
      rentType: 'LANDLORD_PAYABLE',
      deposit: CLEAN_DEPOSIT,
      housingId: DEMO_IDS.housingAlphaXuhui,
      storeId: DEMO_IDS.storeXuhui,
    });
    sharedXuhuiId = xuhui.id;

    const salesmanHousingId = await insertHousing(salesmanMemberId);
    const own = await insertContract({
      label: '业务员本人',
      rentType: 'LANDLORD_PAYABLE',
      deposit: CLEAN_DEPOSIT,
      housingId: salesmanHousingId,
      storeId: DEMO_IDS.storePudong,
      memberId: salesmanMemberId,
    });
    salesmanContractId = own.id;

    const masked = await insertContract({
      label: '无金额',
      rentType: 'LANDLORD_PAYABLE',
      deposit: CLEAN_DEPOSIT,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
    });
    readOnlyContractId = masked.id;
    await insertBill({
      contractId: masked.id,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
      direction: 'PAYABLE',
      amount: '300.00',
      name: masked.name,
      billTerm: '租金',
    });

    const tenantSide = await insertContract({
      label: '不对称租客',
      rentType: 'TENANT_RECEIVABLE',
      deposit: '1500.00',
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
    });
    asymmetricTenantId = tenantSide.id;
    await insertBill({
      contractId: tenantSide.id,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
      direction: 'RECEIVABLE',
      amount: '200.00',
      name: tenantSide.name,
    });
    const landlordSide = await insertContract({
      label: '不对称房东',
      rentType: 'LANDLORD_PAYABLE',
      deposit: CLEAN_DEPOSIT,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
    });
    asymmetricLandlordId = landlordSide.id;

    const partialContract = await insertContract({
      label: '部分合计',
      rentType: 'LANDLORD_PAYABLE',
      deposit: CLEAN_DEPOSIT,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
    });
    partialContractId = partialContract.id;
    await insertBill({
      contractId: partialContract.id,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
      direction: 'PAYABLE',
      amount: '100.00',
      name: partialContract.name,
      sourceType: 'CONTRACT_CYCLE',
      billTerm: '1/12期',
    });
    await insertBill({
      contractId: partialContract.id,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
      direction: 'PAYABLE',
      amount: '300.00',
      name: partialContract.name,
      sourceType: 'CONTRACT_CYCLE',
      billTerm: '2/12期',
    });
  });

  afterAll(async () => {
    if (tenantPrisma) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        if (contractIds.length > 0) {
          await tx.financeBillItem.deleteMany({ where: { bill: { contractId: { in: contractIds } } } });
          await tx.financeBill.deleteMany({ where: { contractId: { in: contractIds } } });
          await tx.approvalInstance.deleteMany({ where: { bizEntityId: { in: contractIds } } });
          await tx.contractTreaty.deleteMany({ where: { id: { in: contractIds } } });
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

  it('金额核对1与7：房东退押金无欠款，预览、审批快照、执行都是应收2000', async () => {
    const company = await switchContext(adminToken, { mode: 'COMPANY' });
    expect(company.status).toBe(200);
    const historical = await insertContract({
      label: '历史旧方向',
      rentType: 'LANDLORD_PAYABLE',
      deposit: CLEAN_DEPOSIT,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
      status: 'SETTLED_CLOSED',
    });
    const historicalBillId = await insertBill({
      contractId: historical.id,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
      direction: 'PAYABLE',
      amount: CLEAN_DEPOSIT,
      name: historical.name,
      sourceType: 'CHECKOUT_SETTLEMENT',
      billTerm: '退房结算单',
    });

    const current = await insertContract({
      label: '核对1',
      rentType: 'LANDLORD_PAYABLE',
      deposit: CLEAN_DEPOSIT,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
    });
    const seen = await preview(current.id, adminToken);
    expect(seen.status).toBe(200);
    expectPreviewAmounts(previewOf(seen), CLEAN_LANDLORD);

    await withCheckoutGate('landlordCheckout', async () => {
      const pending = await checkout(current.id, adminToken, current.version);
      expect(pending.status).toBe(200);
      expect(previewOf(pending).contractStatus).toBe('CHECKING_OUT');
      expect(await settlementBills(current.id)).toEqual([]);
      const snap = await approve(current.id, 'LANDLORD_CHECKOUT');
      expect(snap.depositHeld).toBe(CLEAN_DEPOSIT);
      expect(snap.proratedRentAmount).toBe('0.00');
      expect(snap.unpaidBillsTotal).toBe('0.00');
      expect(snap.extraDeductTotal).toBe('0.00');
      expect(snap.extraRefundTotal).toBe('0.00');
      expect(snap.netRefundOrCollect).toBe(CLEAN_NET);
      expect(snap.depositHeld).toBe(previewOf(seen).depositHeld);
      expect(snap.unpaidBillsTotal).toBe(previewOf(seen).unpaidBillsTotal);
      expect(snap.netRefundOrCollect).toBe(previewOf(seen).netRefundOrCollect);
    });

    expectSettlement(await settlementBills(current.id), {
      direction: 'RECEIVABLE',
      amount: CLEAN_NET,
      bearer: 'LANDLORD',
    });

    const recv = await req(
      'GET',
      `/api/v1/finance/bills?sourceType=CHECKOUT_SETTLEMENT&quickFilter=PENDING_RECV&keyword=${encodeURIComponent(current.name)}&pageSize=50`,
      { token: adminToken },
    );
    expect(recv.status).toBe(200);
    expect(billRowsOf(recv)).toEqual([
      expect.objectContaining({
        contractId: current.id,
        tradeDirection: 'RECEIVABLE',
        receivableAmount: CLEAN_NET,
        isBadDebt: false,
      }),
    ]);
    const pay = await req(
      'GET',
      `/api/v1/finance/bills?sourceType=CHECKOUT_SETTLEMENT&quickFilter=PENDING_PAY&keyword=${encodeURIComponent(current.name)}&pageSize=50`,
      { token: adminToken },
    );
    expect(pay.status).toBe(200);
    expect(billRowsOf(pay)).toEqual([]);

    const arrears = await req('GET', '/api/v1/finance/arrears', { token: adminToken });
    expect(arrears.status).toBe(200);
    const arrearsRow = billRowsOf(arrears).find(
      (row) => row.contractId === current.id && row.sourceType === 'CHECKOUT_SETTLEMENT',
    );
    expect(arrearsRow).toEqual(
      expect.objectContaining({
        contractId: current.id,
        tradeDirection: 'RECEIVABLE',
        receivableAmount: CLEAN_NET,
        isBadDebt: false,
      }),
    );

    const flows = await req(
      'GET',
      `/api/v1/finance/flows?keyword=${encodeURIComponent(current.name)}&pageSize=50`,
      { token: adminToken },
    );
    expect(flows.status).toBe(200);
    expect(billRowsOf(flows)).toEqual([]);
    const allocations = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      return tx.financeFlowAllocation.count({
        where: { bill: { contractId: current.id, sourceType: 'CHECKOUT_SETTLEMENT' } },
      });
    });
    expect(allocations).toBe(0);

    const oldBill = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      return tx.financeBill.findUnique({ where: { id: historicalBillId } });
    });
    expect(oldBill?.tradeDirection).toBe('PAYABLE');
    expect(oldBill ? toMoneyStr(oldBill.receivableAmount) : '').toBe(CLEAN_DEPOSIT);
    expect(oldBill?.sourceType).toBe('CHECKOUT_SETTLEMENT');
    const oldInPay = await req(
      'GET',
      `/api/v1/finance/bills?sourceType=CHECKOUT_SETTLEMENT&quickFilter=PENDING_PAY&keyword=${encodeURIComponent(historical.name)}&pageSize=50`,
      { token: adminToken },
    );
    expect(billRowsOf(oldInPay)).toEqual([
      expect.objectContaining({
        contractId: historical.id,
        tradeDirection: 'PAYABLE',
        receivableAmount: CLEAN_DEPOSIT,
      }),
    ]);
  });

  it('金额核对2：公司欠房东300，反向应收999不计入，净额1700应收', async () => {
    const current = await insertContract({
      label: '核对2',
      rentType: 'LANDLORD_PAYABLE',
      deposit: CLEAN_DEPOSIT,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
    });
    await insertBill({
      contractId: current.id,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
      direction: 'PAYABLE',
      amount: '300.00',
      name: current.name,
      billTerm: '租金',
    });
    await insertBill({
      contractId: current.id,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
      direction: 'RECEIVABLE',
      amount: '999.00',
      name: current.name,
      billTerm: '对向',
    });
    const seen = await preview(current.id, adminToken);
    expect(seen.status).toBe(200);
    expectPreviewAmounts(previewOf(seen), {
      depositHeld: CLEAN_DEPOSIT,
      proratedRentAmount: '0.00',
      unpaidBillsTotal: '300.00',
      extraDeductTotal: '0.00',
      extraRefundTotal: '0.00',
      netRefundOrCollect: '1700.00',
      settlementDirection: 'COLLECT_FROM_COUNTERPARTY',
    });
    expect(previewOf(seen).unpaidBills.map((bill) => bill.debtAmount).sort()).toEqual(['300.00', '999.00']);
    const done = await checkout(current.id, adminToken, current.version);
    expect(done.status).toBe(200);
    expectSettlement(await settlementBills(current.id), {
      direction: 'RECEIVABLE',
      amount: '1700.00',
      bearer: 'LANDLORD',
    });
    const leftover = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      return tx.financeBill.findMany({
        where: { contractId: current.id, deletedAt: null, sourceType: 'MANUAL_ENTRY' },
        orderBy: { debtAmount: 'asc' },
      });
    });
    expect(leftover.map((bill) => `${bill.tradeDirection}:${toMoneyStr(bill.debtAmount)}:${bill.billStatus}`)).toEqual([
      'PAYABLE:300.00:PENDING',
      'RECEIVABLE:999.00:PENDING',
    ]);
  });

  it('金额核对3：欠款大于押金时净额-300，生成应付300', async () => {
    const current = await insertContract({
      label: '核对3',
      rentType: 'LANDLORD_PAYABLE',
      deposit: '500.00',
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
    });
    await insertBill({
      contractId: current.id,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
      direction: 'PAYABLE',
      amount: '800.00',
      name: current.name,
    });
    const seen = await preview(current.id, adminToken);
    expect(seen.status).toBe(200);
    expectPreviewAmounts(previewOf(seen), {
      depositHeld: '500.00',
      proratedRentAmount: '0.00',
      unpaidBillsTotal: '800.00',
      extraDeductTotal: '0.00',
      extraRefundTotal: '0.00',
      netRefundOrCollect: '-300.00',
      settlementDirection: 'PAY_TO_COUNTERPARTY',
    });
    const done = await checkout(current.id, adminToken, current.version);
    expect(done.status).toBe(200);
    expectSettlement(await settlementBills(current.id), {
      direction: 'PAYABLE',
      amount: '300.00',
      bearer: 'COMPANY',
    });
  });

  it('金额核对4：扣款100后审批快照与执行都是应收1900', async () => {
    const adjustment = [{ label: '测试-勿用 损坏赔偿', direction: 'DEDUCT' as const, amount: '100.00' }];
    const direct = await insertContract({
      label: '核对4直接',
      rentType: 'LANDLORD_PAYABLE',
      deposit: CLEAN_DEPOSIT,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
    });
    const directDone = await checkout(direct.id, adminToken, direct.version, adjustment);
    expect(directDone.status).toBe(200);
    expectSettlement(await settlementBills(direct.id), {
      direction: 'RECEIVABLE',
      amount: '1900.00',
      bearer: 'LANDLORD',
    });

    const gated = await insertContract({
      label: '核对4审批',
      rentType: 'LANDLORD_PAYABLE',
      deposit: CLEAN_DEPOSIT,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
    });
    const before = await preview(gated.id, adminToken);
    expect(previewOf(before).netRefundOrCollect).toBe(CLEAN_NET);
    await withCheckoutGate('landlordCheckout', async () => {
      const pending = await checkout(gated.id, adminToken, gated.version, adjustment);
      expect(pending.status).toBe(200);
      expect(previewOf(pending).contractStatus).toBe('CHECKING_OUT');
      const snap = await approve(gated.id, 'LANDLORD_CHECKOUT');
      expect(snap.depositHeld).toBe(CLEAN_DEPOSIT);
      expect(snap.proratedRentAmount).toBe('0.00');
      expect(snap.unpaidBillsTotal).toBe('0.00');
      expect(snap.extraDeductTotal).toBe('100.00');
      expect(snap.extraRefundTotal).toBe('0.00');
      expect(snap.netRefundOrCollect).toBe('1900.00');
    });
    expectSettlement(await settlementBills(gated.id), {
      direction: 'RECEIVABLE',
      amount: '1900.00',
      bearer: 'LANDLORD',
    });
  });

  it('金额核对5与7：租客合同回归仍是应付1300，三处路径相同', async () => {
    const current = await insertContract({
      label: '核对5租客',
      rentType: 'TENANT_RECEIVABLE',
      deposit: '1500.00',
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
    });
    await insertBill({
      contractId: current.id,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
      direction: 'RECEIVABLE',
      amount: '200.00',
      name: current.name,
    });
    await insertBill({
      contractId: current.id,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
      direction: 'PAYABLE',
      amount: '999.00',
      name: current.name,
    });
    const seen = await preview(current.id, adminToken);
    expect(seen.status).toBe(200);
    expectPreviewAmounts(previewOf(seen), {
      depositHeld: '1500.00',
      proratedRentAmount: '0.00',
      unpaidBillsTotal: '200.00',
      extraDeductTotal: '0.00',
      extraRefundTotal: '0.00',
      netRefundOrCollect: '1300.00',
      settlementDirection: 'PAY_TO_COUNTERPARTY',
    });
    await withCheckoutGate('tenantCheckout', async () => {
      const pending = await checkout(current.id, adminToken, current.version);
      expect(pending.status).toBe(200);
      expect(previewOf(pending).contractStatus).toBe('CHECKING_OUT');
      const snap = await approve(current.id, 'TENANT_CHECKOUT');
      expect(snap.depositHeld).toBe('1500.00');
      expect(snap.proratedRentAmount).toBe('0.00');
      expect(snap.unpaidBillsTotal).toBe('200.00');
      expect(snap.extraDeductTotal).toBe('0.00');
      expect(snap.extraRefundTotal).toBe('0.00');
      expect(snap.netRefundOrCollect).toBe('1300.00');
      expect(snap.netRefundOrCollect).toBe(previewOf(seen).netRefundOrCollect);
      expect(snap.unpaidBillsTotal).toBe(previewOf(seen).unpaidBillsTotal);
      expect(snap.depositHeld).toBe(previewOf(seen).depositHeld);
    });
    expectSettlement(await settlementBills(current.id), {
      direction: 'PAYABLE',
      amount: '1300.00',
      bearer: 'COMPANY',
    });
  });

  it('金额核对6：净额为0不生成结算单', async () => {
    const current = await insertContract({
      label: '核对6',
      rentType: 'LANDLORD_PAYABLE',
      deposit: CLEAN_DEPOSIT,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
    });
    await insertBill({
      contractId: current.id,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
      direction: 'PAYABLE',
      amount: CLEAN_DEPOSIT,
      name: current.name,
    });
    const seen = await preview(current.id, adminToken);
    expect(seen.status).toBe(200);
    expectPreviewAmounts(previewOf(seen), {
      depositHeld: CLEAN_DEPOSIT,
      proratedRentAmount: '0.00',
      unpaidBillsTotal: CLEAN_DEPOSIT,
      extraDeductTotal: '0.00',
      extraRefundTotal: '0.00',
      netRefundOrCollect: '0.00',
      settlementDirection: 'NONE',
    });
    const done = await checkout(current.id, adminToken, current.version);
    expect(done.status).toBe(200);
    expect(previewOf(done).contractStatus).toBe('SETTLED_CLOSED');
    expect(await settlementBills(current.id)).toEqual([]);
  });

  it('金额核对8：房东押金未付时，未付押金不当作公司欠款，只扣已开始租期的未付房租', async () => {
    const current = await insertContract({
      label: '核对8-押金未付',
      rentType: 'LANDLORD_PAYABLE',
      deposit: '12000.00',
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
      lifecycleVersion: 2,
    });
    await insertBill({
      contractId: current.id,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
      direction: 'PAYABLE',
      amount: '13000.00',
      name: current.name,
      sourceType: 'CONTRACT_CYCLE',
      billTerm: '1/12期',
      items: [
        { level1Code: '102', level2Code: 'landlord_rent', amount: '1000.00', realAmount: '0.00' },
        { level1Code: '121', level2Code: 'deposit', amount: '12000.00', realAmount: '0.00' },
      ],
    });
    const seen = await preview(current.id, adminToken);
    expect(seen.status).toBe(200);
    expectPreviewAmounts(previewOf(seen), {
      depositHeld: '0.00',
      proratedRentAmount: '0.00',
      unpaidBillsTotal: '1000.00',
      extraDeductTotal: '0.00',
      extraRefundTotal: '0.00',
      netRefundOrCollect: '-1000.00',
      settlementDirection: 'PAY_TO_COUNTERPARTY',
    });
    const done = await checkout(current.id, adminToken, current.version);
    expect(done.status).toBe(200);
    expectSettlement(await settlementBills(current.id), {
      direction: 'PAYABLE',
      amount: '1000.00',
      bearer: 'COMPANY',
    });
  });

  it('R1超管：工作范围切到单店、城市、全公司时可见合同跟着变，无权门店403', async () => {
    const pudong = await switchContext(adminToken, { mode: 'STORE', storeId: DEMO_IDS.storePudong });
    expect(pudong.status).toBe(200);
    const own = await preview(sharedPudongId, adminToken);
    expect(own.status).toBe(200);
    expectPreviewAmounts(previewOf(own), CLEAN_LANDLORD);
    const other = await preview(sharedXuhuiId, adminToken);
    expect(other.status).toBe(404);

    const city = await switchContext(adminToken, { mode: 'CITY', cityId: DEMO_IDS.cityShanghai });
    expect(city.status).toBe(200);
    expect((await preview(sharedPudongId, adminToken)).status).toBe(200);
    expect((await preview(sharedXuhuiId, adminToken)).status).toBe(200);

    const whole = await switchContext(adminToken, { mode: 'COMPANY' });
    expect(whole.status).toBe(200);
    expect((await preview(sharedPudongId, adminToken)).status).toBe(200);
    expect((await preview(sharedXuhuiId, adminToken)).status).toBe(200);

    const denied = await switchContext(adminToken, { mode: 'STORE', storeId: DEMO_IDS.storeNanshan });
    expect(denied.status).toBe(403);
    const back = await switchContext(adminToken, { mode: 'COMPANY' });
    expect(back.status).toBe(200);
  });

  it('R2公司财务与R3店长：本店可退房，他店404，店长不能切到他店', async () => {
    const financeStore = await switchContext(financeToken, { mode: 'STORE', storeId: DEMO_IDS.storePudong });
    expect(financeStore.status).toBe(200);
    const financeOwn = await preview(sharedPudongId, financeToken);
    expect(financeOwn.status).toBe(200);
    expectPreviewAmounts(previewOf(financeOwn), CLEAN_LANDLORD);
    expect((await preview(sharedXuhuiId, financeToken)).status).toBe(404);

    const financeOtherStore = await switchContext(financeToken, { mode: 'STORE', storeId: DEMO_IDS.storeXuhui });
    expect(financeOtherStore.status).toBe(200);
    expect((await preview(sharedXuhuiId, financeToken)).status).toBe(200);
    expect((await preview(sharedPudongId, financeToken)).status).toBe(404);

    const financeCity = await switchContext(financeToken, { mode: 'CITY', cityId: DEMO_IDS.cityShanghai });
    expect(financeCity.status).toBe(200);
    expect((await preview(sharedPudongId, financeToken)).status).toBe(200);
    expect((await preview(sharedXuhuiId, financeToken)).status).toBe(200);

    const financeCompany = await switchContext(financeToken, { mode: 'COMPANY' });
    expect(financeCompany.status).toBe(200);
    expect((await preview(sharedPudongId, financeToken)).status).toBe(200);
    expect((await preview(sharedXuhuiId, financeToken)).status).toBe(200);
    const financeDenied = await switchContext(financeToken, { mode: 'STORE', storeId: DEMO_IDS.storeNanshan });
    expect(financeDenied.status).toBe(403);

    const back = await switchContext(financeToken, { mode: 'STORE', storeId: DEMO_IDS.storePudong });
    expect(back.status).toBe(200);
    const financeContract = await insertContract({
      label: '财务执行',
      rentType: 'LANDLORD_PAYABLE',
      deposit: CLEAN_DEPOSIT,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
    });
    const financeDone = await checkout(financeContract.id, financeToken, financeContract.version);
    expect(financeDone.status).toBe(200);
    expectSettlement(await settlementBills(financeContract.id), {
      direction: 'RECEIVABLE',
      amount: CLEAN_NET,
      bearer: 'LANDLORD',
    });

    const managerOwn = await preview(sharedPudongId, managerToken);
    expect(managerOwn.status).toBe(200);
    expectPreviewAmounts(previewOf(managerOwn), CLEAN_LANDLORD);
    expect((await preview(sharedXuhuiId, managerToken)).status).toBe(404);
    const managerSwitch = await switchContext(managerToken, { mode: 'STORE', storeId: DEMO_IDS.storeXuhui });
    expect(managerSwitch.status).toBe(403);
    const managerContract = await insertContract({
      label: '店长执行',
      rentType: 'LANDLORD_PAYABLE',
      deposit: CLEAN_DEPOSIT,
      housingId: DEMO_IDS.housingAlphaWhole,
      storeId: DEMO_IDS.storePudong,
    });
    const managerDone = await checkout(managerContract.id, managerToken, managerContract.version);
    expect(managerDone.status).toBe(200);
    expectSettlement(await settlementBills(managerContract.id), {
      direction: 'RECEIVABLE',
      amount: CLEAN_NET,
      bearer: 'LANDLORD',
    });
  });

  it('R4业务员：只能预览和退房自己名下合同，金额不是明文', async () => {
    const own = await preview(salesmanContractId, salesmanToken);
    expect(own.status).toBe(200);
    expect(previewOf(own).depositHeld).toBe(REDACTED_MONEY);
    expect(previewOf(own).unpaidBillsTotal).toBe(REDACTED_MONEY);
    expect(previewOf(own).netRefundOrCollect).toBe(REDACTED_MONEY);
    expect(previewOf(own).settlementDirection).toBe('COLLECT_FROM_COUNTERPARTY');
    expect((await preview(sharedPudongId, salesmanToken)).status).toBe(404);
    expect((await checkout(sharedPudongId, salesmanToken, 1)).status).toBe(404);

    const done = await checkout(salesmanContractId, salesmanToken, 1);
    expect(done.status).toBe(200);
    expectSettlement(await settlementBills(salesmanContractId), {
      direction: 'RECEIVABLE',
      amount: CLEAN_NET,
      bearer: 'LANDLORD',
    });
  });

  it('R6无金额权限：押金、欠款、净额和账单欠款都是星号', async () => {
    const seen = await preview(readOnlyContractId, readOnlyToken);
    expect(seen.status).toBe(200);
    const body = previewOf(seen);
    expect(body.depositHeld).toBe(REDACTED_MONEY);
    expect(body.proratedRentAmount).toBe(REDACTED_MONEY);
    expect(body.unpaidBillsTotal).toBe(REDACTED_MONEY);
    expect(body.extraDeductTotal).toBe(REDACTED_MONEY);
    expect(body.extraRefundTotal).toBe(REDACTED_MONEY);
    expect(body.netRefundOrCollect).toBe(REDACTED_MONEY);
    expect(body.unpaidBillsTotal).not.toBe('300.00');
    expect(body.netRefundOrCollect).not.toBe('1700.00');
    expect(body.netRefundOrCollect).not.toBe('0.00');
    expect(body.unpaidBills).toHaveLength(1);
    expect(body.unpaidBills[0]?.debtAmount).toBe(REDACTED_MONEY);
    expect(body.unpaidBills[0]?.tradeDirection).toBe('PAYABLE');
  });

  it('不对称权限：租客预览是明文，房东预览仍遮蔽', async () => {
    const tenantSeen = await preview(asymmetricTenantId, asymmetricToken);
    expect(tenantSeen.status).toBe(200);
    expectPreviewAmounts(previewOf(tenantSeen), {
      depositHeld: '1500.00',
      proratedRentAmount: '0.00',
      unpaidBillsTotal: '200.00',
      extraDeductTotal: '0.00',
      extraRefundTotal: '0.00',
      netRefundOrCollect: '1300.00',
      settlementDirection: 'PAY_TO_COUNTERPARTY',
    });
    const landlordSeen = await preview(asymmetricLandlordId, asymmetricToken);
    expect(landlordSeen.status).toBe(200);
    expect(previewOf(landlordSeen).depositHeld).toBe(REDACTED_MONEY);
    expect(previewOf(landlordSeen).unpaidBillsTotal).toBe(REDACTED_MONEY);
    expect(previewOf(landlordSeen).netRefundOrCollect).toBe(REDACTED_MONEY);
    expect(previewOf(landlordSeen).netRefundOrCollect).not.toBe(CLEAN_NET);
  });

  it('部分金额权限：首期账单被遮蔽时合计与净额不返回可见行的部分和', async () => {
    const seen = await preview(partialContractId, partialToken);
    expect(seen.status).toBe(200);
    const body = previewOf(seen);
    expect(body.depositHeld).toBe(REDACTED_MONEY);
    expect(body.proratedRentAmount).toBe('0.00');
    expect(body.unpaidBillsTotal).toBe(REDACTED_MONEY);
    expect(body.netRefundOrCollect).toBe(REDACTED_MONEY);
    expect(body.unpaidBillsTotal).not.toBe('300.00');
    expect(body.unpaidBillsTotal).not.toBe('400.00');
    expect(body.netRefundOrCollect).not.toBe('1600.00');
    expect(body.netRefundOrCollect).not.toBe('1700.00');
    const first = body.unpaidBills.find((bill) => bill.billTerm === '1/12期');
    const second = body.unpaidBills.find((bill) => bill.billTerm === '2/12期');
    expect(first?.debtAmount).toBe(REDACTED_MONEY);
    expect(second?.debtAmount).toBe('300.00');
  });

  it('R7无退房权限：预览和执行都是403', async () => {
    expect((await preview(sharedPudongId, noCheckoutToken)).status).toBe(403);
    expect((await checkout(sharedPudongId, noCheckoutToken, 1)).status).toBe(403);
  });

  it('R8他店与R9他公司：他店和他公司都是404，他店仍能看自己门店', async () => {
    const own = await preview(sharedXuhuiId, otherStoreToken);
    expect(own.status).toBe(200);
    expectPreviewAmounts(previewOf(own), CLEAN_LANDLORD);
    expect((await preview(sharedPudongId, otherStoreToken)).status).toBe(404);
    expect((await checkout(sharedPudongId, otherStoreToken, 1)).status).toBe(404);

    expect((await preview(sharedPudongId, betaToken)).status).toBe(404);
    expect((await checkout(sharedPudongId, betaToken, 1)).status).toBe(404);
    const foreignBills = await req(
      'GET',
      `/api/v1/finance/bills?keyword=${encodeURIComponent('测试-勿用 张三-浦东共读')}&pageSize=50`,
      { token: betaToken },
    );
    expect(foreignBills.status).toBe(200);
    expect(billRowsOf(foreignBills).some((row) => row.contractId === sharedPudongId)).toBe(false);
  });
});

import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import * as XLSX from 'xlsx';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword, maskPersonName, maskPhone } from '@mengine/domain-rules';
import { AUTH_CODES } from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { DEFAULT_VISIBLE_RANGE } from '../src/common/auth.guards';
import { assertWorkOrderDispatcherEligible } from '../src/common/data-scope.helper';
import { cancelRoomCreditPostApprovals } from '../src/common/work-order-finance.helper';
import type { TenantContext } from '../src/common/tenant.context';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { OperationsService } from '../src/modules/operations/operations.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const VIEW_FLAGS = [
  'viewHouseJoePrice',
  'viewTenantsPhone',
  'viewTenantsName',
  'viewIdCard',
  'viewLeasePrice',
  'viewTenantsDepositMoney',
  'viewHouseDepositMoney',
  'viewHouseName',
  'viewHousePhone',
  'viewTransferBank',
  'viewAccountNumber',
  'viewTransferAccounts',
  'viewTenantsHelperName',
  'viewTenantsSalesmanName',
  'viewTenantsOtherPhone',
  'viewIdAddress',
  'viewPayInfo',
  'viewCohabit',
  'viewTenantsChannelDicName',
  'viewTenantsContractNature',
  'viewLeaseStarttime',
  'viewLeaseEndtime',
  'viewGiveDays',
] as const;

function viewFlags(on: string[] = []): Record<string, boolean> {
  const flags: Record<string, boolean> = {};
  for (const key of VIEW_FLAGS) flags[key] = on.includes(key);
  return flags;
}

function coreSlice(butlerSelfBypass: boolean) {
  return {
    landlordFields: { bankCardNo: false, landlordPhone: false, landlordName: false },
    tenantFields: { tenantPhone: false, tenantName: false, idNumber: false },
    creatorSelfBypass: false,
    salesmanSelfBypass: false,
    butlerSelfBypass,
  };
}

function visiblePolicy(storeIds: string[]) {
  return {
    viewRefineDataMode: 1,
    primaryScopeMode: 'ALL',
    canSeeCityIds: [],
    canSeeStoreIds: storeIds,
    canSeeStoreGroupIds: [],
    canSeeOtherDepositStatus: true,
    canSeeOtherTreatCheckOut: true,
    canSeeOtherTreatBarter: true,
    canSeeOtherTreatSublease: true,
    canSeeRoomIsFreeze: true,
    otherStoreCityIds: [],
    otherStoreIds: [],
    otherStoreGroupIds: [],
    otherStoreNotRented: true,
    otherStoreOneselfDepositStatus: true,
    otherStoreOneselfAlreadyRented: true,
    otherStoreOneselfAlreadyRecv: true,
    otherStoreOtherTreatCheckOut: true,
    otherStoreOtherTreatBarter: true,
    otherStoreOtherTreatSublease: true,
    otherStoreRoomIsFreeze: true,
  };
}

interface OrderRow {
  id: string;
  orderNo: string;
  roomId: string;
  storeId: string;
  description: string;
  collectCost: string;
  partsCost: string;
  progressLabel: string;
  taskClaimLabel: string;
  dispatcherName?: string | null;
  assigneeName?: string | null;
  handbackLabel: string;
  visitResultLabel: string;
  visitRatingAt: string | null;
  dispatchedAt: string | null;
  doorNumber?: string | null;
  roomLabel?: string | null;
  customerPhone: string | null;
  customerName: string | null;
  customerFeedback: string | null;
  repairItemLabel: string;
  timeSlot: string | null;
  registrarLabel: string;
  completedAtLabel: string;
  preAuditStatus?: string;
  preAuditApprovalId?: string | null;
  preAuditApprovalVersion?: number | null;
  preAuditReissueRequired?: boolean;
  orderStatus?: string;
  creditPostStatus?: string;
  version: number;
}

interface SummaryBody {
  total: number;
  collectCost: string;
  partsCost: string;
  collectTotal: string;
  partsTotal: string;
  wechatCount: number;
  staffReportCount: number;
  auditStats: {
    preAuditPending: number;
    preAuditApproved: number;
    unposted: number;
    pendingPost: number;
    posted: number;
  };
}

describe('维修保洁静态约束', () => {
  it('工作台待办不调用工单金额汇总，查询也不取出费用', () => {
    const source = fs.readFileSync(
      path.resolve(__dirname, '../src/modules/operations/workbench.service.ts'),
      'utf8',
    );
    expect(source.includes('getWorkOrderSummary')).toBe(false);
    expect(source.includes('collectCost')).toBe(false);
    expect(source.includes('partsCost')).toBe(false);
    expect(source).toContain('select: { kind: true, orderStatus: true, categoryCode: true, createdAt: true }');
  });

  it('工单服务的金额遮蔽走 redactAggregate，不新写星号字面量', () => {
    const source = fs.readFileSync(
      path.resolve(__dirname, '../src/modules/operations/operations.service.ts'),
      'utf8',
    );
    expect(source.includes("'***'")).toBe(false);
    expect(source.includes('"***"')).toBe(false);
    expect(source).toContain('redactAggregate');
    expect(source).toContain('workOrderMoneyVisible');
  });

  it('工单创建/换房与房源转店共用房间行锁，人员校验与离职交接共用人员行锁', () => {
    const operations = fs.readFileSync(
      path.resolve(__dirname, '../src/modules/operations/operations.service.ts'),
      'utf8',
    );
    const dataScope = fs.readFileSync(path.resolve(__dirname, '../src/common/data-scope.helper.ts'), 'utf8');
    const iam = fs.readFileSync(path.resolve(__dirname, '../src/modules/iam/iam.service.ts'), 'utf8');
    expect(operations).toContain('lockRoomForUpdate');
    expect(dataScope).toContain('export async function lockRoomForUpdate');
    expect(dataScope).toContain('FOR UPDATE');
    expect(iam).toContain('FOR UPDATE');
  });
});

describe('维修保洁对齐全房通', () => {
  let app: NestFastifyApplication;
  let tenantPrisma: TenantPrismaService;
  let adminToken = '';
  let betaToken = '';
  const tokens: Record<string, string> = {};
  const memberIds: Record<string, string> = {};
  const positionIds: string[] = [];
  const userIds: string[] = [];
  const memberIdList: string[] = [];
  const housingIds: string[] = [];
  const roomIds: string[] = [];
  const contractIds: string[] = [];
  const orderIds: string[] = [];
  const patrolTaskIds: string[] = [];
  const billIds: string[] = [];
  const stamp = Date.now().toString().slice(-6);
  const moneyTag = `测试-勿用 金额${stamp}`;
  const scopeTag = `测试-勿用 跨店${stamp}`;
  const phoneTag = `测试-勿用 管家${stamp}`;
  const selfTag = `测试-勿用 业务员${stamp}`;
  const formTag = `测试-勿用 表单${stamp}`;
  let moneyRoomId = '';
  let moneyDoor = '';
  let xuhuiRoomId = '';
  let phoneRoomId = '';
  let otherPhoneRoomId = '';
  let orderA: OrderRow;
  let orderB: OrderRow;
  let orderC: OrderRow;
  let pudongScope: OrderRow;
  let xuhuiScope: OrderRow;

  function requirePassword(): string {
    const value = process.env.E2E_SEED_PASSWORD;
    if (!value) throw new Error('E2E_SEED_PASSWORD must be set for work-order-qft.spec.ts');
    return value;
  }

  async function req(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    opts?: { token?: string; body?: unknown },
  ) {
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
    const json = text ? (JSON.parse(text) as { data?: unknown; error?: { message?: string }; meta?: { pagination?: { page: number; pageSize: number; total: number } } }) : null;
    return { status: res.statusCode, json };
  }

  async function reqBinary(url: string, token: string) {
    const res = await app.inject({
      method: 'GET',
      url,
      headers: { authorization: `Bearer ${token}` },
    });
    return { status: res.statusCode, buffer: res.rawPayload };
  }

  async function switchScope(token: string, body: { mode: 'STORE'; storeId: string } | { mode: 'CITY'; cityId: string } | { mode: 'COMPANY' }) {
    const res = await req('PUT', '/api/v1/auth/work-context', { token, body });
    expect(res.status).toBe(200);
  }

  async function createHistoricalCreditPostApproval(currentId: string, address?: string) {
    const id = randomUUID();
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const current = await tx.approvalInstance.findUniqueOrThrow({ where: { id: currentId } });
      return tx.approvalInstance.create({
        data: {
          id,
          companyId: current.companyId,
          approvalNo: `SP-GDZ-HIST-${id.slice(0, 12)}`,
          bizScene: current.bizScene,
          bizEntityType: current.bizEntityType,
          bizEntityId: current.bizEntityId,
          requiredAuthCode: current.requiredAuthCode,
          storeId: current.storeId,
          applicantMemberId: current.applicantMemberId,
          auditStatus: 'PENDING',
          payloadSnapshot: {
            ...(current.payloadSnapshot as Record<string, string>),
            ...(address === undefined ? {} : { address }),
            creditPostApprovalId: id,
          },
        },
        select: { id: true },
      });
    });
  }

  async function creditPostSnapshot(orderId: string, overrides: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const order = await tx.repairWorkOrder.findUniqueOrThrow({
        where: { id: orderId },
        include: { room: { include: { housing: { include: { community: true } } } } },
      });
      const amount = order.responsibility === 'TENANT'
        ? (order.collectCost.greaterThan(0) ? order.collectCost : order.partsCost)
        : (order.partsCost.greaterThan(0) ? order.partsCost : order.collectCost);
      return {
        orderNo: order.orderNo,
        address: `${order.room.housing.community.communityName} ${order.room.housing.doorNumber} ${order.room.roomNumber}`,
        billAmount: amount.toFixed(2),
        direction: order.responsibility === 'TENANT' ? 'RECEIVABLE' : 'PAYABLE',
        responsibility: order.responsibility,
        roomId: order.roomId,
        storeId: order.storeId,
        collectCost: order.collectCost.toFixed(2),
        partsCost: order.partsCost.toFixed(2),
        ...overrides,
      };
    });
  }

  async function createCreditPostApprovalForOrder(input: {
    orderId: string;
    storeId: string;
    snapshot: Record<string, unknown>;
    auditStatus?: 'PENDING' | 'IN_REVIEW';
    submittedAt?: Date;
    id?: string;
  }) {
    const id = input.id ?? randomUUID();
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.approvalInstance.create({
        data: {
          id,
          companyId: DEMO_IDS.companyAlpha,
          approvalNo: `SP-GDZ-SNAP-${id.slice(0, 12)}`,
          bizScene: 'REPAIR_CREDIT_POST',
          bizEntityType: 'RepairWorkOrder',
          bizEntityId: input.orderId,
          requiredAuthCode: 'approval:business:decide',
          storeId: input.storeId,
          applicantMemberId: DEMO_IDS.memberAlphaAdmin,
          auditStatus: input.auditStatus ?? 'PENDING',
          ...(input.submittedAt ? { submittedAt: input.submittedAt } : {}),
          payloadSnapshot: input.snapshot as Prisma.InputJsonValue,
        },
      });
    });
    return id;
  }

  async function createStaff(input: {
    key: string;
    roleName: string;
    dataRange: 'COMPANY' | 'STORE' | 'SELF';
    storeId: string;
    authCodes: string[];
    viewOn?: string[];
    butlerBypass?: boolean;
    visibleStoreIds?: string[];
  }) {
    const password = requirePassword();
    const position = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `WQ${input.key}${stamp}`.slice(0, 32),
        roleName: `测试-勿用 ${input.roleName}${stamp}`,
        dataRange: input.dataRange,
        viewHousingDataMode: 1,
        authCodes: input.authCodes,
        fieldMaskingConfig: viewFlags(input.viewOn ?? []),
        corePermissions: {
          WHOLE: coreSlice(input.butlerBypass === true),
          JOINT: coreSlice(input.butlerBypass === true),
          CENTRALIZED: coreSlice(input.butlerBypass === true),
        },
        visibleRangePolicy: visiblePolicy(input.visibleStoreIds ?? [input.storeId]),
      },
    });
    expect(position.status).toBe(201);
    const positionId = (position.json?.data as { id: string }).id;
    positionIds.push(positionId);
    const userId = randomUUID();
    const memberId = randomUUID();
    userIds.push(userId);
    memberIdList.push(memberId);
    memberIds[input.key] = memberId;
    const username = `qft.wo.${input.key}.${stamp}@demo.local`;
    await tenantPrisma.runtime.userAccount.create({
      data: {
        id: userId,
        username,
        realName: `测试-勿用 ${input.roleName}`,
        phoneEncrypted: `enc-${userId}`,
        phoneHash: `ph-${userId}`,
        phoneMasked: '138****0000',
        passwordHash: hashPassword(password),
        status: 'ACTIVE',
      },
    });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: memberId,
          companyId: DEMO_IDS.companyAlpha,
          userId,
          displayName: `测试-勿用 ${input.roleName}`,
          userNumber: `WQ${input.key}${stamp}`.slice(0, 20),
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: input.storeId,
          positionId,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: username, password, companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.status).toBe(200);
    tokens[input.key] = (login.json?.data as { tokens: { accessToken: string } }).tokens.accessToken;
  }

  async function createHousing(storeId: string, doorNumber: string, businessType: 'WHOLE' | 'JOINT' | 'CENTRALIZED' = 'WHOLE') {
    const houseCode = `TY${stamp}${housingIds.length}${doorNumber.length}`.slice(0, 32);
    const created = await req('POST', '/api/v1/housings', {
      token: adminToken,
      body: {
        storeId,
        communityId: DEMO_IDS.communityAlpha1,
        businessType,
        houseCode,
        doorNumber,
        roomCount: 1,
        defaultPricingAmount: '2800.00',
        ownerFloorPrice: '2200.00',
      },
    });
    expect(created.status).toBe(201);
    const housingId = (created.json?.data as { id: string }).id;
    housingIds.push(housingId);
    const detail = await req('GET', `/api/v1/housings/${housingId}`, { token: adminToken });
    expect(detail.status).toBe(200);
    const roomId = (detail.json?.data as { rooms: Array<{ id: string }> }).rooms[0]?.id;
    expect(roomId).toBeTruthy();
    roomIds.push(roomId as string);
    return { housingId, roomId: roomId as string, houseCode, doorNumber };
  }

  async function createContract(housingId: string, roomId: string) {
    const created = await req('POST', '/api/v1/contracts', {
      token: adminToken,
      body: {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        housingId,
        roomId,
        counterpartyName: '测试-勿用 张三',
        counterpartyPhone: '13800000000',
        contractStart: '2026-11-01',
        contractEnd: '2027-10-31',
        rentPrice: '2800.00',
        depositMoney: '2800.00',
        paymentMethodCode: 'monthly',
      },
    });
    expect(created.status).toBe(201);
    contractIds.push((created.json?.data as { id: string }).id);
  }

  async function createOrder(input: {
    roomId: string;
    storeId: string;
    kind?: 'REPAIR' | 'CLEANING' | 'PATROL';
    source?: 'PC' | 'WECHAT_TENANT' | 'SYSTEM_AUTO';
    description: string;
    collectCost: string;
    partsCost?: string;
    responsibility?: 'TENANT' | 'COMPANY' | 'LANDLORD';
    categoryCode?: string;
    repairItemLabel?: string;
    timeSlot?: string;
    assigneeMemberId?: string;
    butlerMemberId?: string;
    directEnterRepair?: boolean;
    token?: string;
  }) {
    const created = await req('POST', '/api/v1/work-orders', {
      token: input.token ?? adminToken,
      body: {
        storeId: input.storeId,
        roomId: input.roomId,
        kind: input.kind ?? 'REPAIR',
        source: input.source ?? 'PC',
        categoryCode: input.categoryCode ?? null,
        ...(input.repairItemLabel ? { repairItemLabel: input.repairItemLabel } : {}),
        ...(input.timeSlot ? { timeSlot: input.timeSlot } : {}),
        ...(input.assigneeMemberId ? { assigneeMemberId: input.assigneeMemberId } : {}),
        description: input.description,
        directEnterRepair: input.directEnterRepair ?? false,
        responsibility: input.responsibility ?? 'TENANT',
        collectCost: input.collectCost,
        partsCost: input.partsCost ?? '0.00',
        ...(input.butlerMemberId ? { butlerMemberId: input.butlerMemberId } : {}),
      },
    });
    expect(created.status).toBe(201);
    const id = (created.json?.data as { id: string }).id;
    orderIds.push(id);
    return id;
  }

  async function reportPatrolIssue(taskId: string) {
    const result = await req('POST', `/api/v1/patrol/tasks/${taskId}/complete`, {
      token: adminToken,
      body: { status: 'ISSUE_FOUND', score: 80, checkResults: [{ itemName: '渗水检查', passed: false }] },
    });
    expect(result.status).toBe(200);
  }

  async function listOrders(token: string, query: string) {
    const res = await req('GET', `/api/v1/work-orders?${query}`, { token });
    return res;
  }

  async function summaryOf(token: string, query: string) {
    const res = await req('GET', `/api/v1/work-orders/summary?${query}`, { token });
    expect(res.status).toBe(200);
    return res.json?.data as SummaryBody;
  }

  async function readAuditGatePayload(): Promise<Record<string, unknown>> {
    const res = await req('GET', '/api/v1/rules/effective?ruleDomain=AUDIT_GATE', { token: adminToken });
    expect(res.status).toBe(200);
    const rules = res.json?.data as Array<{ ruleKey: string; effectiveValue?: Record<string, unknown> }>;
    return (rules.find((rule) => rule.ruleKey === 'contract_gates')?.effectiveValue ?? {}) as Record<string, unknown>;
  }

  async function putAuditGatePayload(payload: Record<string, unknown>, merge = false) {
    const res = await req('PUT', `/api/v1/rules/COMPANY/${DEMO_IDS.companyAlpha}`, {
      token: adminToken,
      body: {
        ruleDomain: 'AUDIT_GATE',
        ruleKey: 'contract_gates',
        rulePayload: payload,
        ...(merge ? { mergeRulePayload: true } : {}),
      },
    });
    expect(res.status).toBe(200);
    return (res.json?.data as { rulePayload: Record<string, unknown> }).rulePayload;
  }

  async function putScopedAuditGatePayload(input: {
    scopeType: 'COMPANY' | 'STORE' | 'COMMUNITY' | 'ROOM';
    scopeId: string;
    payload: Record<string, unknown>;
    businessType?: 'WHOLE' | 'JOINT' | 'CENTRALIZED' | null;
    merge?: boolean;
  }) {
    const res = await req('PUT', `/api/v1/rules/${input.scopeType}/${input.scopeId}`, {
      token: adminToken,
      body: {
        ruleDomain: 'AUDIT_GATE',
        ruleKey: 'contract_gates',
        businessType: input.businessType,
        rulePayload: input.payload,
        ...(input.merge ? { mergeRulePayload: true } : {}),
      },
    });
    expect(res.status).toBe(200);
    return (res.json?.data as { rulePayload: Record<string, unknown> }).rulePayload;
  }

  function rowsOf(res: { json: { data?: unknown } | null }): OrderRow[] {
    return (res.json?.data ?? []) as OrderRow[];
  }

  async function billsForOrder(orderNo: string) {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.financeBill.findMany({
        where: { billTerm: { contains: orderNo }, deletedAt: null },
        select: { id: true, receivableAmount: true },
      }),
    );
  }

  beforeAll(async () => {
    const password = requirePassword();
    app = await NestFactory.create<NestFastifyApplication>(
      AppModule,
      new FastifyAdapter({ logger: false }),
      { logger: false },
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    tenantPrisma = app.get(TenantPrismaService);
    const adminLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password, companyId: DEMO_IDS.companyAlpha },
    });
    expect(adminLogin.status).toBe(200);
    adminToken = (adminLogin.json?.data as { tokens: { accessToken: string } }).tokens.accessToken;
    const betaLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password, companyId: DEMO_IDS.companyBeta },
    });
    expect(betaLogin.status).toBe(200);
    betaToken = (betaLogin.json?.data as { tokens: { accessToken: string } }).tokens.accessToken;
    await switchScope(adminToken, { mode: 'COMPANY' });

    await createStaff({
      key: 'r2',
      roleName: '公司财务',
      dataRange: 'COMPANY',
      storeId: DEMO_IDS.storePudong,
      authCodes: [AUTH_CODES.WORKORDER_REPAIR_MANAGE, AUTH_CODES.FINANCE_BILL_VIEW, AUTH_CODES.FINANCE_BILL_CREATE],
      viewOn: ['viewLeasePrice', 'viewTenantsDepositMoney', 'viewTenantsPhone', 'viewTenantsName'],
    });
    await createStaff({
      key: 'r3',
      roleName: '店长',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storePudong,
      authCodes: [AUTH_CODES.WORKORDER_REPAIR_MANAGE, AUTH_CODES.FINANCE_BILL_VIEW, AUTH_CODES.FINANCE_BILL_CREATE],
      viewOn: ['viewLeasePrice', 'viewTenantsName'],
    });
    await createStaff({
      key: 'r4',
      roleName: '业务员',
      dataRange: 'SELF',
      storeId: DEMO_IDS.storePudong,
      authCodes: [AUTH_CODES.WORKORDER_REPAIR_MANAGE],
    });
    await createStaff({
      key: 'r5',
      roleName: '管家',
      dataRange: 'SELF',
      storeId: DEMO_IDS.storePudong,
      authCodes: [AUTH_CODES.WORKORDER_REPAIR_MANAGE],
      viewOn: ['viewTenantsPhone', 'viewTenantsName'],
      butlerBypass: true,
    });
    await createStaff({
      key: 'r6',
      roleName: '只读无金额',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storePudong,
      authCodes: [AUTH_CODES.WORKORDER_REPAIR_MANAGE],
    });
    await createStaff({
      key: 'r7',
      roleName: '无工单权限',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storePudong,
      authCodes: [AUTH_CODES.LEASE_HOUSING_VIEW],
    });
    await createStaff({
      key: 'r8',
      roleName: '他店用户',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storeXuhui,
      authCodes: [AUTH_CODES.WORKORDER_REPAIR_MANAGE, AUTH_CODES.FINANCE_BILL_VIEW],
    });
    await createStaff({
      key: 'r9',
      roleName: '旧草稿人员',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storePudong,
      authCodes: [AUTH_CODES.WORKORDER_REPAIR_MANAGE],
    });
    await createStaff({
      key: 'r10',
      roleName: '旧店审批人',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storePudong,
      authCodes: [
        AUTH_CODES.APPROVAL_BUSINESS_VIEW,
        AUTH_CODES.APPROVAL_BUSINESS_DECIDE,
        AUTH_CODES.WORKORDER_REPAIR_MANAGE,
      ],
    });
    await createStaff({
      key: 'r11',
      roleName: '待解除执行人',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storePudong,
      authCodes: [AUTH_CODES.WORKORDER_REPAIR_MANAGE],
    });
    await createStaff({
      key: 'r12',
      roleName: '可制单无账单查看',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storePudong,
      authCodes: [AUTH_CODES.WORKORDER_REPAIR_MANAGE, AUTH_CODES.FINANCE_BILL_CREATE],
    });
    await createStaff({
      key: 'r13',
      roleName: '离职交接被交接人',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storePudong,
      authCodes: [AUTH_CODES.WORKORDER_REPAIR_MANAGE],
    });
    await createStaff({
      key: 'r14',
      roleName: '离职交接继任人',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storePudong,
      authCodes: [AUTH_CODES.WORKORDER_REPAIR_MANAGE],
    });
    await createStaff({
      key: 'r15',
      roleName: '新店工单',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storeXuhui,
      authCodes: [AUTH_CODES.WORKORDER_REPAIR_MANAGE],
      viewOn: ['viewTenantsPhone', 'viewTenantsName'],
    });

    const moneyHousing = await createHousing(DEMO_IDS.storePudong, `测试-勿用甲${stamp}`);
    moneyRoomId = moneyHousing.roomId;
    moneyDoor = moneyHousing.doorNumber;
    const xuhuiHousing = await createHousing(DEMO_IDS.storeXuhui, `测试-勿用乙${stamp}`);
    xuhuiRoomId = xuhuiHousing.roomId;
    const phoneHousing = await createHousing(DEMO_IDS.storePudong, `测试-勿用丙${stamp}`);
    phoneRoomId = phoneHousing.roomId;
    const otherHousing = await createHousing(DEMO_IDS.storePudong, `测试-勿用丁${stamp}`);
    otherPhoneRoomId = otherHousing.roomId;
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.room.update({
        where: { id: phoneRoomId },
        data: { butlerMemberId: memberIds.r5, roomButlerMemberId: memberIds.r5 },
      });
      await tx.housing.update({
        where: { id: phoneHousing.housingId },
        data: { butlerMemberId: memberIds.r5 },
      });
    });
    await createContract(phoneHousing.housingId, phoneRoomId);
    await createContract(otherHousing.housingId, otherPhoneRoomId);

    await createOrder({
      roomId: moneyRoomId,
      storeId: DEMO_IDS.storePudong,
      description: `${moneyTag} 维修A`,
      collectCost: '200.00',
      partsCost: '80.00',
      categoryCode: '水管',
    });
    await createOrder({
      roomId: moneyRoomId,
      storeId: DEMO_IDS.storePudong,
      description: `${moneyTag} 维修B`,
      collectCost: '150.50',
      partsCost: '0.00',
      categoryCode: '电路',
    });
    await createOrder({
      roomId: moneyRoomId,
      storeId: DEMO_IDS.storePudong,
      kind: 'CLEANING',
      description: `${moneyTag} 保洁C`,
      collectCost: '60.00',
      partsCost: '0.00',
    });
    await createOrder({
      roomId: moneyRoomId,
      storeId: DEMO_IDS.storePudong,
      description: `${scopeTag} 浦东`,
      collectCost: '11.00',
    });
    await createOrder({
      roomId: xuhuiRoomId,
      storeId: DEMO_IDS.storeXuhui,
      description: `${scopeTag} 徐汇`,
      collectCost: '22.00',
    });
    await createOrder({
      roomId: moneyRoomId,
      storeId: DEMO_IDS.storePudong,
      description: `${selfTag} 本人`,
      collectCost: '9.00',
      butlerMemberId: memberIds.r4,
    });
    await createOrder({
      roomId: moneyRoomId,
      storeId: DEMO_IDS.storePudong,
      description: `${selfTag} 他人`,
      collectCost: '8.00',
      butlerMemberId: DEMO_IDS.memberAlphaAdmin,
    });
    const ownPhoneId = await createOrder({
      roomId: phoneRoomId,
      storeId: DEMO_IDS.storePudong,
      description: `${phoneTag} 管辖`,
      collectCost: '7.00',
      butlerMemberId: memberIds.r5,
    });
    const otherPhoneId = await createOrder({
      roomId: otherPhoneRoomId,
      storeId: DEMO_IDS.storePudong,
      description: `${phoneTag} 非管辖`,
      collectCost: '6.00',
      butlerMemberId: DEMO_IDS.memberAlphaAdmin,
    });
    const claimed = await req('POST', `/api/v1/work-orders/${otherPhoneId}/transition`, {
      token: adminToken,
      body: { nextStatus: 'DISPATCHED', assigneeMemberId: memberIds.r5, version: 1 },
    });
    expect(claimed.status).toBe(200);
    for (const id of [ownPhoneId, otherPhoneId]) {
      const noted = await req('PATCH', `/api/v1/work-orders/${id}`, {
        token: adminToken,
        body: {
          tenantCommentText: '请联系13800000000处理',
          version: id === otherPhoneId ? 2 : 1,
        },
      });
      expect(noted.status).toBe(200);
    }

    const listed = await listOrders(adminToken, `keyword=${encodeURIComponent(moneyTag)}&pageSize=20`);
    expect(listed.status).toBe(200);
    const rows = rowsOf(listed);
    orderA = rows.find((row) => row.description.includes('维修A')) as OrderRow;
    orderB = rows.find((row) => row.description.includes('维修B')) as OrderRow;
    orderC = rows.find((row) => row.description.includes('保洁C')) as OrderRow;
    expect(orderA?.collectCost).toBe('200.00');
    expect(orderB?.collectCost).toBe('150.50');
    expect(orderC?.collectCost).toBe('60.00');
    const scoped = await listOrders(adminToken, `keyword=${encodeURIComponent(scopeTag)}&pageSize=20`);
    pudongScope = rowsOf(scoped).find((row) => row.description.includes('浦东')) as OrderRow;
    xuhuiScope = rowsOf(scoped).find((row) => row.description.includes('徐汇')) as OrderRow;
    expect(pudongScope?.id).toBeTruthy();
    expect(xuhuiScope?.id).toBeTruthy();
  });

  afterAll(async () => {
    if (tenantPrisma) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        const roomBills = roomIds.length
          ? await tx.financeBill.findMany({ where: { roomId: { in: roomIds } }, select: { id: true } })
          : [];
        const allBillIds = [...new Set([...billIds, ...roomBills.map((bill) => bill.id)])];
        if (allBillIds.length > 0) {
          await tx.financeFlowAllocation.deleteMany({ where: { billId: { in: allBillIds } } });
          await tx.financeBillItem.deleteMany({ where: { billId: { in: allBillIds } } });
          await tx.financeBill.deleteMany({ where: { id: { in: allBillIds } } });
        }
        if (orderIds.length > 0) {
          await tx.approvalInstance.deleteMany({ where: { bizEntityId: { in: orderIds } } });
          await tx.repairWorkOrder.deleteMany({ where: { id: { in: orderIds } } });
        }
        if (patrolTaskIds.length > 0) {
          await tx.patrolTask.deleteMany({ where: { id: { in: patrolTaskIds } } });
        }
        if (contractIds.length > 0) await tx.contractTreaty.deleteMany({ where: { id: { in: contractIds } } });
        if (roomIds.length > 0) await tx.room.deleteMany({ where: { id: { in: roomIds } } });
        if (housingIds.length > 0) await tx.housing.deleteMany({ where: { id: { in: housingIds } } });
        if (memberIdList.length > 0) await tx.companyMember.deleteMany({ where: { id: { in: memberIdList } } });
        if (positionIds.length > 0) await tx.positionRole.deleteMany({ where: { id: { in: positionIds } } });
      });
      if (userIds.length > 0) {
        await tenantPrisma.runtime.userAccount.deleteMany({ where: { id: { in: userIds } } });
      }
    }
    if (app) await app.close();
  });

  it('清单1 超管看全部金额、底栏和删除入口数据', async () => {
    const repair = await summaryOf(adminToken, `kind=REPAIR&keyword=${encodeURIComponent(moneyTag)}`);
    expect(repair.collectCost).toBe('350.50');
    expect(repair.partsCost).toBe('80.00');
    expect(repair.collectTotal).toBe('350.50');
    expect(repair.partsTotal).toBe('80.00');
    expect(repair.total).toBe(2);
    const list = await listOrders(adminToken, `kind=REPAIR&keyword=${encodeURIComponent(moneyTag)}&pageSize=20`);
    expect(list.status).toBe(200);
    const amounts = rowsOf(list).map((row) => row.collectCost).sort();
    expect(amounts).toEqual(['150.50', '200.00']);
    expect(orderA.visitRatingAt).toBeNull();
    expect(orderA.dispatchedAt).toBeNull();
    expect(orderA.repairItemLabel).toBe('待接入');
    expect(orderA.registrarLabel).toBe('待接入');
    expect(orderA.completedAtLabel).toBe('待接入');
    expect(orderA.taskClaimLabel).toBe('未领取');
    expect(orderA.progressLabel).toBe('待派单');
    expect(orderA.handbackLabel).toBe('未交差');
    expect(orderA.visitResultLabel).toBe('未回访');
  });

  it('空置维修/登记保洁表单新增字段可写入并回读：报修物品、时间段、维修人员', async () => {
    const id = await createOrder({
      roomId: moneyRoomId,
      storeId: DEMO_IDS.storePudong,
      description: `${formTag} 空置维修表单`,
      collectCost: '0.00',
      categoryCode: '空置维修',
      repairItemLabel: '电器类/冰箱',
      timeSlot: '上午都可以',
      assigneeMemberId: memberIds.r5,
    });
    const listed = await listOrders(adminToken, `keyword=${encodeURIComponent(formTag)}&pageSize=20`);
    expect(listed.status).toBe(200);
    const row = rowsOf(listed).find((item) => item.id === id) as OrderRow;
    expect(row.repairItemLabel).toBe('电器类/冰箱');
    expect(row.timeSlot).toBe('上午都可以');
    expect(row.progressLabel).toBe('待派单');
    expect(row.taskClaimLabel).toBe('未领取');
    expect(row.collectCost).toBe('0.00');
  });

  it('仅工单管理权限即可拉取范围内表单人员并提交，不依赖 system:org:manage', async () => {
    const storeScoped = await req('GET', `/api/v1/work-orders/form-members?storeId=${DEMO_IDS.storePudong}`, {
      token: tokens.r5,
    });
    expect(storeScoped.status).toBe(200);
    const memberRows = storeScoped.json?.data as Array<{ id: string; displayName: string; storeId: string }>;
    expect(memberRows.some((member) => member.id === memberIds.r5)).toBe(true);
    expect(memberRows.every((member) => member.storeId === DEMO_IDS.storePudong)).toBe(true);
    expect(memberRows.some((member) => member.id === memberIds.r8)).toBe(false);
    const denied = await req('GET', `/api/v1/work-orders/form-members?storeId=${DEMO_IDS.storePudong}`, {
      token: tokens.r7,
    });
    expect(denied.status).toBe(403);
    const outOfScope = await req('GET', `/api/v1/work-orders/form-members?storeId=${DEMO_IDS.storePudong}`, {
      token: tokens.r8,
    });
    expect(outOfScope.status).toBe(404);

    const description = `${formTag} 工单权限提交`;
    const created = await req('POST', '/api/v1/work-orders', {
      token: tokens.r5,
      body: {
        storeId: DEMO_IDS.storePudong,
        roomId: phoneRoomId,
        kind: 'REPAIR',
        source: 'PC',
        categoryCode: '空置维修',
        repairItemLabel: '电器类/冰箱',
        timeSlot: '上午都可以',
        description,
        directEnterRepair: false,
        responsibility: 'COMPANY',
        collectCost: '0.00',
        partsCost: '0.00',
        assigneeMemberId: memberIds.r5,
      },
    });
    expect(created.status).toBe(201);
    orderIds.push((created.json?.data as { id: string }).id);
    const rows = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(description)}&pageSize=20`));
    const row = rows.find((item) => item.id === (created.json?.data as { id: string }).id) as OrderRow;
    expect(row.assigneeName).toBe('测试-勿用 管家');
    expect(row.taskClaimLabel).toBe('未领取');
    expect(row.repairItemLabel).toBe('电器类/冰箱');
  });

  it('创建时执行人和管家沿用名单门店与在职条件，旧草稿调店或停用不能提交', async () => {
    const description = `${formTag} 旧草稿人员`;
    try {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.companyMember.update({
          where: { id: memberIds.r9 },
          data: { storeId: DEMO_IDS.storeXuhui },
        });
      });
      const moved = await req('POST', '/api/v1/work-orders', {
        token: adminToken,
        body: {
          storeId: DEMO_IDS.storePudong,
          roomId: moneyRoomId,
          kind: 'REPAIR',
          source: 'PC',
          description: `${description} 调店`,
          directEnterRepair: false,
          responsibility: 'COMPANY',
          collectCost: '0.00',
          partsCost: '0.00',
          assigneeMemberId: memberIds.r9,
        },
      });
      expect(moved.status).toBe(404);
      expect(moved.json?.error?.message).toContain('已调店或已停用');

      const crossStoreButler = await req('POST', '/api/v1/work-orders', {
        token: adminToken,
        body: {
          storeId: DEMO_IDS.storePudong,
          roomId: moneyRoomId,
          kind: 'REPAIR',
          source: 'PC',
          description: `${description} 跨店管家`,
          directEnterRepair: false,
          responsibility: 'COMPANY',
          collectCost: '0.00',
          partsCost: '0.00',
          butlerMemberId: memberIds.r9,
        },
      });
      expect(crossStoreButler.status).toBe(404);
      expect(crossStoreButler.json?.error?.message).toBe('工单管家不存在、已调店或已停用');

      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.companyMember.update({
          where: { id: memberIds.r9 },
          data: { storeId: DEMO_IDS.storePudong, employmentStatus: 'RESIGNED' },
        });
      });
      const resigned = await req('POST', '/api/v1/work-orders', {
        token: adminToken,
        body: {
          storeId: DEMO_IDS.storePudong,
          roomId: moneyRoomId,
          kind: 'REPAIR',
          source: 'PC',
          description: `${description} 停用`,
          directEnterRepair: false,
          responsibility: 'COMPANY',
          collectCost: '0.00',
          partsCost: '0.00',
          butlerMemberId: memberIds.r9,
        },
      });
      expect(resigned.status).toBe(404);
      expect(resigned.json?.error?.message).toContain('已调店或已停用');
      const listed = await listOrders(adminToken, `keyword=${encodeURIComponent(description)}&pageSize=20`);
      expect(listed.status).toBe(200);
      expect(rowsOf(listed)).toEqual([]);
    } finally {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.companyMember.update({
          where: { id: memberIds.r9 },
          data: { storeId: DEMO_IDS.storePudong, employmentStatus: 'ACTIVE' },
        });
      });
    }
  });

  it('创建工单按房间核定门店，并对最终写入的继承管家执行同组校验', async () => {
    const tag = `${formTag} 继承管家`;
    const originalRoom = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.room.findUnique({
        where: { id: moneyRoomId },
        select: { roomButlerMemberId: true, butlerMemberId: true, housingId: true },
      }),
    );
    const originalHousingButler = originalRoom
      ? await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
          tx.housing.findUnique({ where: { id: originalRoom.housingId }, select: { butlerMemberId: true } }),
        )
      : null;
    const originalMember = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.companyMember.findUnique({
        where: { id: memberIds.r9 },
        select: { storeId: true, employmentStatus: true, isDisabled: true },
      }),
    );
    try {
      const baseBody = {
        storeId: DEMO_IDS.storePudong,
        roomId: moneyRoomId,
        kind: 'REPAIR',
        source: 'PC',
        directEnterRepair: false,
        responsibility: 'COMPANY',
        collectCost: '0.00',
        partsCost: '0.00',
      };

      // 请求门店与房间所属门店不一致必须拒绝，不能把工单挂到请求的门店。
      const mismatch = await req('POST', '/api/v1/work-orders', {
        token: adminToken,
        body: { ...baseBody, storeId: DEMO_IDS.storeXuhui, description: `${tag} 门店不一致` },
      });
      expect(mismatch.status).toBe(404);
      expect(mismatch.json?.error?.message).toBe('工单门店与房间所属门店不一致');

      // 不传 butlerMemberId，房间继承的管家已调店 -> 拒绝，且不能落库非法管家。
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.companyMember.update({
          where: { id: memberIds.r9 },
          data: { storeId: DEMO_IDS.storeXuhui, employmentStatus: 'ACTIVE', isDisabled: false },
        });
        await tx.room.update({
          where: { id: moneyRoomId },
          data: { roomButlerMemberId: memberIds.r9, butlerMemberId: memberIds.r9 },
        });
        if (originalRoom) {
          await tx.housing.update({
            where: { id: originalRoom.housingId },
            data: { butlerMemberId: memberIds.r9 },
          });
        }
      });
      const movedInherited = await req('POST', '/api/v1/work-orders', {
        token: adminToken,
        body: { ...baseBody, description: `${tag} 房间管家调店` },
      });
      expect(movedInherited.status).toBe(404);
      expect(movedInherited.json?.error?.message).toBe('工单管家不存在、已调店或已停用');

      // 房间管家清空后，房源继承的管家已停用 -> 同样拒绝。
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.companyMember.update({
          where: { id: memberIds.r9 },
          data: { storeId: DEMO_IDS.storePudong, employmentStatus: 'RESIGNED', isDisabled: true },
        });
        await tx.room.update({
          where: { id: moneyRoomId },
          data: { roomButlerMemberId: null, butlerMemberId: null },
        });
      });
      const disabledInherited = await req('POST', '/api/v1/work-orders', {
        token: adminToken,
        body: { ...baseBody, description: `${tag} 房源管家停用` },
      });
      expect(disabledInherited.status).toBe(404);
      expect(disabledInherited.json?.error?.message).toBe('工单管家不存在、已调店或已停用');

      const listed = await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}&pageSize=20`);
      expect(listed.status).toBe(200);
      expect(rowsOf(listed)).toEqual([]);
    } finally {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        if (originalMember) {
          await tx.companyMember.update({
            where: { id: memberIds.r9 },
            data: {
              storeId: originalMember.storeId,
              employmentStatus: originalMember.employmentStatus,
              isDisabled: originalMember.isDisabled,
            },
          });
        }
        if (originalRoom) {
          await tx.room.update({
            where: { id: moneyRoomId },
            data: {
              roomButlerMemberId: originalRoom.roomButlerMemberId,
              butlerMemberId: originalRoom.butlerMemberId,
            },
          });
          await tx.housing.update({
            where: { id: originalRoom.housingId },
            data: { butlerMemberId: originalHousingButler?.butlerMemberId ?? null },
          });
        }
      });
    }
  });

  it('巡房转维修写入的转单人不算任务已领取，真正派单后才显示已领取', async () => {
    const patrol = await req('POST', '/api/v1/patrol/tasks', {
      token: adminToken,
      body: {
        roomId: moneyRoomId,
        roomAddress: `测试-勿用 巡房转单${stamp}`,
        storeId: DEMO_IDS.storePudong,
        butlerMemberId: memberIds.r5,
        inspectorName: '测试-勿用 巡检员',
        scheduledDate: '2026-11-30',
        remark: '测试-勿用 巡房转维修',
      },
    });
    expect(patrol.status).toBe(201);
    const patrolTaskId = (patrol.json?.data as { id: string }).id;
    patrolTaskIds.push(patrolTaskId);
    const pendingConversion = await req('POST', `/api/v1/patrol/tasks/${patrolTaskId}/convert-repair`, { token: adminToken });
    expect(pendingConversion.status).toBe(409);
    await reportPatrolIssue(patrolTaskId);
    const converted = await req('POST', `/api/v1/patrol/tasks/${patrolTaskId}/convert-repair`, {
      token: adminToken,
    });
    expect(converted.status).toBe(200);
    const convertedOrderId = (converted.json?.data as { workOrderId: string }).workOrderId;
    orderIds.push(convertedOrderId);
    const convertedOrderNo = (converted.json?.data as { orderNo: string }).orderNo;
    const convertedRow = rowsOf(
      await listOrders(adminToken, `keyword=${encodeURIComponent(convertedOrderNo)}&pageSize=20`),
    ).find((row) => row.id === convertedOrderId);
    expect(convertedRow?.dispatcherName).toBeTruthy();
    expect(convertedRow?.dispatchedAt).toBeNull();
    expect(convertedRow?.taskClaimLabel).toBe('未领取');
    expect(convertedRow?.progressLabel).toBe('待派单');

    const dispatched = await req('POST', `/api/v1/work-orders/${convertedOrderId}/transition`, {
      token: adminToken,
      body: { nextStatus: 'DISPATCHED', version: convertedRow?.version },
    });
    expect(dispatched.status).toBe(200);
    const afterDispatch = rowsOf(
      await listOrders(adminToken, `keyword=${encodeURIComponent(convertedOrderNo)}&pageSize=20`),
    ).find((row) => row.id === convertedOrderId);
    expect(afterDispatch?.taskClaimLabel).toBe('已领取');
    expect(afterDispatch?.dispatchedAt).toBeNull();
  });

  it('基础设置按键合并不覆盖其它审核门，且客户端声明来源不能绕过维修前审', async () => {
    const original = await readAuditGatePayload();
    const tag = `测试-勿用 前审${stamp}`;
    try {
      await putAuditGatePayload({
        ...original,
        tenantCheckout: true,
        repairCreditPost: true,
        repairPreAudit: false,
      });
      const merged = await putAuditGatePayload({ repairPreAudit: true }, true);
      expect(merged.repairPreAudit).toBe(true);
      expect(merged.tenantCheckout).toBe(true);
      expect(merged.repairCreditPost).toBe(true);
      const persisted = await readAuditGatePayload();
      expect(persisted.repairPreAudit).toBe(true);
      expect(persisted.tenantCheckout).toBe(true);
      expect(persisted.repairCreditPost).toBe(true);

      const pcId = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: `${tag} PC维修`,
        collectCost: '0.00',
        assigneeMemberId: memberIds.r5,
      });
      const systemId = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        source: 'SYSTEM_AUTO',
        description: `${tag} 系统自动`,
        collectCost: '0.00',
      });
      // 普通工单角色在通用创建入口声明 SYSTEM_AUTO，也不能跳过前审。
      const staffSystemId = await createOrder({
        token: tokens.r5,
        roomId: phoneRoomId,
        storeId: DEMO_IDS.storePudong,
        source: 'SYSTEM_AUTO',
        description: `${tag} 员工声明系统自动`,
        collectCost: '0.00',
      });
      const patrolId = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        kind: 'PATROL',
        description: `${tag} 巡房`,
        collectCost: '0.00',
      });
      const wechatId = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        source: 'WECHAT_TENANT',
        description: `${tag} 微信报修`,
        collectCost: '0.00',
      });
      // 可信巡房转单由服务端自己确定来源，不经过通用入口，仍按既有口径免员工登记前审。
      const patrolTask = await req('POST', '/api/v1/patrol/tasks', {
        token: adminToken,
        body: {
          roomId: moneyRoomId,
          roomAddress: `${tag} 巡房转单`,
          storeId: DEMO_IDS.storePudong,
          butlerMemberId: memberIds.r5,
          inspectorName: '测试-勿用 巡检员',
          scheduledDate: '2026-11-30',
          remark: `${tag} 前审开启时转单`,
        },
      });
      expect(patrolTask.status).toBe(201);
      const patrolTaskId = (patrolTask.json?.data as { id: string }).id;
      patrolTaskIds.push(patrolTaskId);
      await reportPatrolIssue(patrolTaskId);
      const converted = await req('POST', `/api/v1/patrol/tasks/${patrolTaskId}/convert-repair`, {
        token: adminToken,
      });
      expect(converted.status).toBe(200);
      const trustedConvertedId = (converted.json?.data as { workOrderId: string }).workOrderId;
      orderIds.push(trustedConvertedId);
      const listed = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}&pageSize=20`));
      const byId = new Map(listed.map((row) => [row.id, row]));
      expect(byId.get(pcId)?.progressLabel).toBe('待客服审核');
      expect(byId.get(pcId)?.preAuditStatus).toBe('PENDING');
      expect(byId.get(pcId)?.taskClaimLabel).toBe('未领取');
      expect(byId.get(systemId)?.progressLabel).toBe('待客服审核');
      expect(byId.get(systemId)?.preAuditStatus).toBe('PENDING');
      expect(byId.get(staffSystemId)?.progressLabel).toBe('待客服审核');
      expect(byId.get(staffSystemId)?.preAuditStatus).toBe('PENDING');
      expect(byId.get(patrolId)?.progressLabel).toBe('待派单');
      expect(byId.get(patrolId)?.preAuditStatus).toBe('NOT_REQUIRED');
      expect(byId.get(wechatId)?.progressLabel).toBe('待客服审核');
      expect(byId.get(wechatId)?.preAuditStatus).toBe('PENDING');
      expect(byId.get(trustedConvertedId)?.progressLabel).toBe('待派单');
      expect(byId.get(trustedConvertedId)?.preAuditStatus).toBe('APPROVED');

      const pendingPc = byId.get(pcId);
      expect(pendingPc?.preAuditApprovalId).toBeTruthy();
      expect(pendingPc?.preAuditApprovalVersion).toBe(1);

      // 只有工单权限、没有审批决定权的人不能通过统一审批放行。
      const deniedApprove = await req(
        'POST',
        `/api/v1/approvals/${pendingPc?.preAuditApprovalId}/decision`,
        {
          token: tokens.r5,
          body: { decision: 'APPROVE', version: pendingPc?.preAuditApprovalVersion },
        },
      );
      expect(deniedApprove.status).toBe(403);

      // 工单流转接口也不能绕过统一审批。
      const bypassed = await req('POST', `/api/v1/work-orders/${pcId}/transition`, {
        token: adminToken,
        body: { nextStatus: 'SUBMITTED', version: 1 },
      });
      expect(bypassed.status).toBe(409);
      expect(bypassed.json?.error?.message).toContain('统一审批决定');
      const stillPending = rowsOf(
        await listOrders(adminToken, `keyword=${encodeURIComponent(`${tag} PC维修`)}&pageSize=20`),
      )[0];
      expect(stillPending.progressLabel).toBe('待客服审核');
      expect(stillPending.preAuditStatus).toBe('PENDING');

      const approved = await req(
        'POST',
        `/api/v1/approvals/${pendingPc?.preAuditApprovalId}/decision`,
        {
          token: adminToken,
          body: { decision: 'APPROVE', version: pendingPc?.preAuditApprovalVersion },
        },
      );
      expect(approved.status).toBe(200);
      const afterApprove = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(`${tag} PC维修`)}&pageSize=20`))[0];
      expect(afterApprove.progressLabel).toBe('待派单');
      expect(afterApprove.preAuditStatus).toBe('APPROVED');
      expect(afterApprove.taskClaimLabel).toBe('未领取');
    } finally {
      await putAuditGatePayload(original);
    }
  });

  it('待前审工单禁止入账，审批回写不倒退已入账单状态且不留账单不一致', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 前审入账`;
    const simulateLegacyPost = async (orderId: string, code: string) =>
      tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        const order = await tx.repairWorkOrder.findUnique({
          where: { id: orderId },
          select: { storeId: true, roomId: true, orderNo: true },
        });
        if (!order) throw new Error('legacy work order not found');
        const room = await tx.room.findUnique({ where: { id: order.roomId }, select: { housingId: true } });
        const bill = await tx.financeBill.create({
          data: {
            companyId: DEMO_IDS.companyAlpha,
            billCode: `ZD-LEGACY-${code}-${stamp}-${randomUUID().slice(0, 4)}`,
            storeId: order.storeId,
            housingId: room?.housingId ?? null,
            roomId: order.roomId,
            sourceType: 'WORK_ORDER',
            tradeDirection: 'RECEIVABLE',
            counterpartyType: 'TENANT',
            counterpartyName: '租客维修承担方',
            propertyAddressSnapshot: '测试-勿用 历史入账',
            billTerm: `历史入账 ${order.orderNo}`,
            tradeDate: new Date(),
            receivableAmount: '1.00',
            realAmount: '0.00',
            debtAmount: '1.00',
            billStatus: 'PENDING',
            salesmanMemberId: memberIds.r2,
          },
        });
        billIds.push(bill.id);
        await tx.repairWorkOrder.update({
          where: { id: orderId },
          data: {
            orderStatus: 'POSTED_TO_FINANCE',
            creditPostStatus: 'POSTED',
            financeBillId: bill.id,
            version: { increment: 1 },
          },
        });
        return bill.id;
      });

    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: true, repairCreditPost: false });
      const pendingId = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: `${tag} 待审`,
        collectCost: '120.00',
      });
      const pendingRow = rowsOf(
        await listOrders(adminToken, `keyword=${encodeURIComponent(`${tag} 待审`)}&pageSize=20`),
      )[0];
      expect(pendingRow.progressLabel).toBe('待客服审核');

      const blocked = await req('POST', `/api/v1/work-orders/${pendingId}/post-to-finance`, {
        token: adminToken,
        body: { version: pendingRow.version },
      });
      expect(blocked.status).toBe(409);
      expect(blocked.json?.error?.message).toBe('待客服审核的工单不可入账，请先完成统一前审');
      const pendingDb = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id: pendingId },
          select: { orderStatus: true, creditPostStatus: true, financeBillId: true },
        }),
      );
      expect(pendingDb?.orderStatus).toBe('PRE_AUDIT_PENDING');
      expect(pendingDb?.creditPostStatus).toBe('UNPOSTED');
      expect(pendingDb?.financeBillId).toBeNull();

      // 模拟历史路径「先入账再审批」：审批不得把已入账单倒回 SUBMITTED，整个决定回滚。
      const approveId = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: `${tag} 历史通过`,
        collectCost: '130.00',
      });
      const approveRow = rowsOf(
        await listOrders(adminToken, `keyword=${encodeURIComponent(`${tag} 历史通过`)}&pageSize=20`),
      )[0];
      const approveBillId = await simulateLegacyPost(approveId, 'APPROVE');
      const approved = await req(
        'POST',
        `/api/v1/approvals/${approveRow.preAuditApprovalId}/decision`,
        {
          token: adminToken,
          body: { decision: 'APPROVE', version: approveRow.preAuditApprovalVersion },
        },
      );
      expect(approved.status).toBe(409);
      expect(approved.json?.error?.message).toContain('已回滚');
      const approvedDb = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id: approveId },
          select: { orderStatus: true, preAuditStatus: true, creditPostStatus: true, financeBillId: true },
        }),
      );
      expect(approvedDb?.orderStatus).toBe('POSTED_TO_FINANCE');
      expect(approvedDb?.preAuditStatus).toBe('PENDING');
      expect(approvedDb?.creditPostStatus).toBe('POSTED');
      expect(approvedDb?.financeBillId).toBe(approveBillId);
      const approvedBill = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.financeBill.findFirst({ where: { id: approveBillId, deletedAt: null }, select: { id: true } }),
      );
      expect(approvedBill?.id).toBe(approveBillId);
      const approvedInstance = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.approvalInstance.findUnique({
          where: { id: approveRow.preAuditApprovalId as string },
          select: { auditStatus: true, version: true },
        }),
      );
      expect(approvedInstance?.auditStatus).toBe('PENDING');
      expect(approvedInstance?.version).toBe(approveRow.preAuditApprovalVersion);

      // 驳回同样不得把已有账单的已入账状态改成 WAIVED。
      const rejectId = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: `${tag} 历史驳回`,
        collectCost: '140.00',
      });
      const rejectRow = rowsOf(
        await listOrders(adminToken, `keyword=${encodeURIComponent(`${tag} 历史驳回`)}&pageSize=20`),
      )[0];
      const rejectBillId = await simulateLegacyPost(rejectId, 'REJECT');
      const rejected = await req(
        'POST',
        `/api/v1/approvals/${rejectRow.preAuditApprovalId}/decision`,
        {
          token: adminToken,
          body: { decision: 'REJECT', version: rejectRow.preAuditApprovalVersion },
        },
      );
      expect(rejected.status).toBe(409);
      expect(rejected.json?.error?.message).toContain('已回滚');
      const rejectedDb = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id: rejectId },
          select: { orderStatus: true, preAuditStatus: true, creditPostStatus: true, financeBillId: true },
        }),
      );
      expect(rejectedDb?.orderStatus).toBe('POSTED_TO_FINANCE');
      expect(rejectedDb?.preAuditStatus).toBe('PENDING');
      expect(rejectedDb?.creditPostStatus).toBe('POSTED');
      expect(rejectedDb?.financeBillId).toBe(rejectBillId);
      const rejectedBill = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.financeBill.findFirst({ where: { id: rejectBillId, deletedAt: null }, select: { id: true } }),
      );
      expect(rejectedBill?.id).toBe(rejectBillId);
      const rejectedInstance = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.approvalInstance.findUnique({
          where: { id: rejectRow.preAuditApprovalId as string },
          select: { auditStatus: true, version: true },
        }),
      );
      expect(rejectedInstance?.auditStatus).toBe('PENDING');
      expect(rejectedInstance?.version).toBe(rejectRow.preAuditApprovalVersion);
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('规则按键合并并发保存不同键后，repairPreAudit、tenantCheckout、repairCreditPost 都保留', async () => {
    const original = await readAuditGatePayload();
    try {
      await putAuditGatePayload({
        ...original,
        tenantCheckout: true,
        repairCreditPost: true,
        repairPreAudit: false,
      });
      await Promise.all([
        putAuditGatePayload({ repairPreAudit: true }, true),
        putAuditGatePayload({ tenantCheckout: false }, true),
        putAuditGatePayload({ repairCreditPost: false }, true),
      ]);
      const persisted = await readAuditGatePayload();
      expect(persisted.repairPreAudit).toBe(true);
      expect(persisted.tenantCheckout).toBe(false);
      expect(persisted.repairCreditPost).toBe(false);
    } finally {
      await putAuditGatePayload(original);
    }
  });

  it('规则只合并 payload 时保留未提交的 businessType', async () => {
    const where = {
      companyId_scopeType_scopeId_ruleDomain_ruleKey: {
        companyId: DEMO_IDS.companyAlpha,
        scopeType: 'COMPANY' as const,
        scopeId: DEMO_IDS.companyAlpha,
        ruleDomain: 'AUDIT_GATE' as const,
        ruleKey: 'contract_gates',
      },
    };
    const original = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.businessRuleConfig.findUnique({ where, select: { businessType: true, rulePayload: true } }),
    );
    try {
      const ruleUrl = `/api/v1/rules/COMPANY/${DEMO_IDS.companyAlpha}`;
      const fullReplace = await req('PUT', ruleUrl, {
        token: adminToken,
        body: {
          ruleDomain: 'AUDIT_GATE',
          ruleKey: 'contract_gates',
          businessType: 'WHOLE',
          rulePayload: (original?.rulePayload ?? {}) as Record<string, unknown>,
        },
      });
      expect(fullReplace.status).toBe(200);
      const beforeMerge = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.businessRuleConfig.findUnique({ where, select: { businessType: true } }),
      );
      expect(beforeMerge?.businessType).toBe('WHOLE');

      // 只合并且不传 businessType：不能把库里的 WHOLE 写成 NULL。
      const merged = await putAuditGatePayload({ repairPreAudit: false }, true);
      expect(merged.repairPreAudit).toBe(false);
      const afterMerge = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.businessRuleConfig.findUnique({ where, select: { businessType: true } }),
      );
      expect(afterMerge?.businessType).toBe('WHOLE');
    } finally {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.businessRuleConfig.update({
          where,
          data: {
            businessType: original?.businessType ?? null,
            rulePayload: (original?.rulePayload ?? {}) as never,
          },
        });
      });
    }
  });

  it('金额核对：维修含 A+B 为 350.50/80.00，保洁为 60.00，只剩 B 为 150.50/0.00', async () => {
    const repair = await summaryOf(adminToken, `kind=REPAIR&keyword=${encodeURIComponent(moneyTag)}`);
    expect(repair.collectCost).toBe('350.50');
    expect(repair.partsCost).toBe('80.00');
    const cleaning = await summaryOf(adminToken, `kind=CLEANING&keyword=${encodeURIComponent(moneyTag)}`);
    expect(cleaning.collectCost).toBe('60.00');
    expect(cleaning.partsCost).toBe('0.00');
    expect(cleaning.total).toBe(1);
    const onlyB = await summaryOf(
      adminToken,
      `kind=REPAIR&keyword=${encodeURIComponent(`${moneyTag} 维修B`)}`,
    );
    expect(onlyB.collectCost).toBe('150.50');
    expect(onlyB.partsCost).toBe('0.00');
    expect(onlyB.total).toBe(1);
    const byDoor = await summaryOf(
      adminToken,
      `kind=REPAIR&doorNumber=${encodeURIComponent(moneyDoor)}&keyword=${encodeURIComponent(moneyTag)}`,
    );
    expect(byDoor.collectCost).toBe('350.50');
    const byCategory = await summaryOf(
      adminToken,
      `kind=REPAIR&categoryCode=${encodeURIComponent('水管')}&keyword=${encodeURIComponent(moneyTag)}`,
    );
    expect(byCategory.collectCost).toBe('200.00');
    expect(byCategory.partsCost).toBe('80.00');
  });

  it('金额核对：31 条跨页后两页底栏都是 31.00，默认每页 20 条', async () => {
    const tag = `测试-勿用 分页${stamp}`;
    for (let index = 0; index < 31; index += 1) {
      await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: `${tag} ${index}`,
        collectCost: '1.00',
        partsCost: '0.00',
      });
    }
    const query = `kind=REPAIR&keyword=${encodeURIComponent(tag)}`;
    const page1 = await listOrders(adminToken, `${query}&page=1&pageSize=30`);
    const page2 = await listOrders(adminToken, `${query}&page=2&pageSize=30`);
    expect(page1.status).toBe(200);
    expect(page2.status).toBe(200);
    expect(rowsOf(page1)).toHaveLength(30);
    expect(rowsOf(page2)).toHaveLength(1);
    expect(page1.json?.meta?.pagination?.total).toBe(31);
    expect(page2.json?.meta?.pagination?.total).toBe(31);
    const summary1 = await summaryOf(adminToken, query);
    const summary2 = await summaryOf(adminToken, query);
    expect(summary1.collectCost).toBe('31.00');
    expect(summary2.collectCost).toBe('31.00');
    expect(summary1.partsCost).toBe('0.00');
    expect(summary1.total).toBe(31);
    const hidden = await summaryOf(tokens.r6, query);
    expect(hidden.collectCost).toBe('***');
    expect(hidden.partsCost).toBe('***');
    expect(hidden.collectTotal).toBe('***');
    expect(hidden.partsTotal).toBe('***');
    const defaultPage = await listOrders(adminToken, query);
    expect(defaultPage.json?.meta?.pagination?.pageSize).toBe(20);
    expect(defaultPage.json?.meta?.pagination?.total).toBe(31);
    const hiddenRows = await listOrders(tokens.r6, `${query}&pageSize=30`);
    expect(rowsOf(hiddenRows).every((row) => row.collectCost === '***' && row.partsCost === '***')).toBe(true);
  });

  it('清单2 财务和店长只看当前范围，传他店门店返回 403', async () => {
    await switchScope(tokens.r2, { mode: 'STORE', storeId: DEMO_IDS.storePudong });
    const pudong = await summaryOf(tokens.r2, `keyword=${encodeURIComponent(scopeTag)}`);
    expect(pudong.collectCost).toBe('11.00');
    expect(pudong.total).toBe(1);
    const denied = await listOrders(tokens.r2, `storeId=${DEMO_IDS.storeXuhui}&keyword=${encodeURIComponent(scopeTag)}`);
    expect(denied.status).toBe(403);
    await switchScope(tokens.r2, { mode: 'CITY', cityId: DEMO_IDS.cityShanghai });
    const city = await summaryOf(tokens.r2, `keyword=${encodeURIComponent(scopeTag)}`);
    expect(city.collectCost).toBe('33.00');
    expect(city.total).toBe(2);
    await switchScope(tokens.r2, { mode: 'COMPANY' });
    const company = await summaryOf(tokens.r2, `keyword=${encodeURIComponent(scopeTag)}`);
    expect(company.collectCost).toBe('33.00');
    expect(company.partsCost).toBe('0.00');
    await switchScope(tokens.r2, { mode: 'STORE', storeId: DEMO_IDS.storeXuhui });
    const xuhui = await summaryOf(tokens.r2, `keyword=${encodeURIComponent(scopeTag)}`);
    expect(xuhui.collectCost).toBe('22.00');
    expect(xuhui.total).toBe(1);
    const managerDenied = await listOrders(
      tokens.r3,
      `storeId=${DEMO_IDS.storeXuhui}&keyword=${encodeURIComponent(scopeTag)}`,
    );
    expect(managerDenied.status).toBe(403);
    const managerList = await listOrders(tokens.r3, `keyword=${encodeURIComponent(scopeTag)}`);
    expect(managerList.status).toBe(200);
    expect(rowsOf(managerList).map((row) => row.id)).toEqual([pudongScope.id]);
  });

  it('清单3 业务员只看自己负责的工单', async () => {
    const list = await listOrders(tokens.r4, `keyword=${encodeURIComponent(selfTag)}&pageSize=20`);
    expect(list.status).toBe(200);
    const rows = rowsOf(list);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.description).toContain('本人');
    expect(rows.map((row) => row.description).join('')).not.toContain('他人');
  });

  it('清单4 无金额权限时行和底栏都是星号，编号地址进展仍可见', async () => {
    const list = await listOrders(tokens.r6, `keyword=${encodeURIComponent(moneyTag)}&pageSize=20`);
    expect(list.status).toBe(200);
    const rows = rowsOf(list);
    expect(rows.length).toBeGreaterThanOrEqual(3);
    for (const row of rows) {
      expect(row.collectCost).toBe('***');
      expect(row.partsCost).toBe('***');
      expect(row.orderNo.length).toBeGreaterThan(0);
      expect(row.progressLabel.length).toBeGreaterThan(0);
    }
    const summary = await summaryOf(tokens.r6, `kind=REPAIR&keyword=${encodeURIComponent(moneyTag)}`);
    expect(summary.collectCost).toBe('***');
    expect(summary.partsCost).toBe('***');
    expect(summary.collectTotal).toBe('***');
    expect(summary.partsTotal).toBe('***');
    expect(summary.total).toBe(2);
  });

  it('清单5 客户电话和姓名：超管明文，无权限掩码，管家只对自己管辖房间绕过', async () => {
    const adminList = await listOrders(adminToken, `keyword=${encodeURIComponent(phoneTag)}&pageSize=20`);
    const adminRows = rowsOf(adminList);
    expect(adminRows).toHaveLength(2);
    for (const row of adminRows) {
      expect(row.customerPhone).toBe('13800000000');
      expect(row.customerName).toBe('测试-勿用 张三');
      expect(row.customerFeedback).toBe('请联系13800000000处理');
    }
    const hidden = rowsOf(await listOrders(tokens.r6, `keyword=${encodeURIComponent(phoneTag)}&pageSize=20`));
    expect(hidden).toHaveLength(2);
    for (const row of hidden) {
      expect(row.customerPhone).toBe('138****0000');
      expect(row.customerName).toBe('测*******');
      expect(row.customerFeedback).toBe('请联系138****0000处理');
    }
    const butlerRows = rowsOf(await listOrders(tokens.r5, `keyword=${encodeURIComponent(phoneTag)}&pageSize=20`));
    const own = butlerRows.find((row) => row.description.endsWith(' 管辖'));
    const other = butlerRows.find((row) => row.description.endsWith(' 非管辖'));
    expect(own?.customerPhone).toBe('13800000000');
    expect(own?.customerName).toBe('测试-勿用 张三');
    expect(own?.customerFeedback).toBe('请联系13800000000处理');
    expect(other?.customerPhone).toBe('138****0000');
    expect(other?.customerFeedback).toBe('请联系138****0000处理');
  });

  it('清单6 掩码不能写回金额和评语', async () => {
    const before = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(`${moneyTag} 维修B`)}`))[0];
    expect(before?.collectCost).toBe('150.50');
    const money = await req('PATCH', `/api/v1/work-orders/${orderB.id}`, {
      token: adminToken,
      body: { collectCost: '***', version: before?.version },
    });
    expect(money.status).toBe(400);
    expect(money.json?.error?.message).toContain('不能写回掩码');
    const phone = await req('PATCH', `/api/v1/work-orders/${orderB.id}`, {
      token: adminToken,
      body: { tenantCommentText: '请联系138****0000处理', version: before?.version },
    });
    expect(phone.status).toBe(400);
    expect(phone.json?.error?.message).toContain('不能写回掩码');
    const after = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(`${moneyTag} 维修B`)}`))[0];
    expect(after?.collectCost).toBe('150.50');
    expect(after?.partsCost).toBe('0.00');
    expect(after?.version).toBe(before?.version);
    expect(after?.customerFeedback ?? null).toBe(before?.customerFeedback ?? null);
  });

  it('清单7 无权限删除 403，他店删除 404，批量夹带他店整批拒绝', async () => {
    const forbidden = await req('DELETE', `/api/v1/work-orders/${orderB.id}`, { token: tokens.r7 });
    expect(forbidden.status).toBe(403);
    const missing = await req('PATCH', `/api/v1/work-orders/${pudongScope.id}`, {
      token: tokens.r8,
      body: { description: '测试-勿用 不应写上', version: pudongScope.version },
    });
    expect(missing.status).toBe(404);
    const batch = await req('POST', '/api/v1/work-orders/batch-delete', {
      token: tokens.r3,
      body: { orderIds: [pudongScope.id, xuhuiScope.id] },
    });
    expect(batch.status).toBe(404);
    const still = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(scopeTag)}&pageSize=20`));
    expect(still.map((row) => row.id).sort()).toEqual([pudongScope.id, xuhuiScope.id].sort());
    const disposableId = await createOrder({
      roomId: moneyRoomId,
      storeId: DEMO_IDS.storePudong,
      description: `测试-勿用 删除${stamp}`,
      collectCost: '10.00',
    });
    const before = await summaryOf(adminToken, `keyword=${encodeURIComponent(`测试-勿用 删除${stamp}`)}`);
    expect(before.collectCost).toBe('10.00');
    const removed = await req('DELETE', `/api/v1/work-orders/${disposableId}`, { token: tokens.r3 });
    expect(removed.status).toBe(204);
    const after = await summaryOf(adminToken, `keyword=${encodeURIComponent(`测试-勿用 删除${stamp}`)}`);
    expect(after.collectCost).toBe('0.00');
    expect(after.total).toBe(0);
    const gone = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(`测试-勿用 删除${stamp}`)}`));
    expect(gone).toEqual([]);
  });

  it('清单7a 工单随房源转店后原门店单删 404，工单不被软删或改成 CANCELLED', async () => {
    const targetStore = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.storeFront.findUniqueOrThrow({
        where: { id: DEMO_IDS.storeXuhui },
        select: { houseCodePrefix: true },
      }),
    );
    const originalPrefix = targetStore.houseCodePrefix;
    const tag = `${formTag} 转店单删${stamp}`;
    try {
      if (!originalPrefix?.trim()) {
        await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
          await tx.storeFront.update({
            where: { id: DEMO_IDS.storeXuhui },
            data: { houseCodePrefix: 'XH' },
          });
        });
      }
      const housing = await createHousing(DEMO_IDS.storePudong, `测试-勿用 转店单删${stamp}`);
      const id = await createOrder({
        roomId: housing.roomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '12.00',
      });
      const before = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUniqueOrThrow({
          where: { id },
          select: { storeId: true, version: true, deletedAt: true, orderStatus: true },
        }),
      );
      expect(before.storeId).toBe(DEMO_IDS.storePudong);

      // 走真实房源转店路径，而不是只改工单门店字段。
      const transferred = await req('POST', '/api/v1/housings/transfer-store', {
        token: adminToken,
        body: {
          transferType: 1,
          businessType: 'WHOLE',
          beforeStoreId: DEMO_IDS.storePudong,
          afterStoreId: DEMO_IDS.storeXuhui,
          housingIds: [housing.housingId],
        },
      });
      expect(transferred.status).toBe(200);
      expect((transferred.json?.data as { migratedWorkOrderCount: number }).migratedWorkOrderCount).toBe(1);
      const afterMove = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUniqueOrThrow({
          where: { id },
          select: { storeId: true, version: true, deletedAt: true, orderStatus: true },
        }),
      );
      expect(afterMove.storeId).toBe(DEMO_IDS.storeXuhui);
      expect(afterMove.version).toBe(before.version + 1);

      // r3 是原门店（浦东）店长：工单已随房源迁到徐汇，原店单删必须失败。
      const denied = await req('DELETE', `/api/v1/work-orders/${id}`, { token: tokens.r3 });
      expect(denied.status).toBe(404);
      const afterDenied = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUniqueOrThrow({
          where: { id },
          select: { storeId: true, version: true, deletedAt: true, orderStatus: true },
        }),
      );
      expect(afterDenied.storeId).toBe(DEMO_IDS.storeXuhui);
      expect(afterDenied.deletedAt).toBeNull();
      expect(afterDenied.orderStatus).toBe(afterMove.orderStatus);
      expect(afterDenied.orderStatus).not.toBe('CANCELLED');
      expect(afterDenied.version).toBe(afterMove.version);

      // 新门店（徐汇）操作人仍可按当前范围删除未入账工单。
      const removed = await req('DELETE', `/api/v1/work-orders/${id}`, { token: tokens.r8 });
      expect(removed.status).toBe(204);
      const afterRemoved = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUniqueOrThrow({
          where: { id },
          select: { deletedAt: true, orderStatus: true },
        }),
      );
      expect(afterRemoved.deletedAt).not.toBeNull();
      expect(afterRemoved.orderStatus).toBe('CANCELLED');
    } finally {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.storeFront.update({
          where: { id: DEMO_IDS.storeXuhui },
          data: { houseCodePrefix: originalPrefix },
        });
      });
    }
  });

  it('清单7b 预检后房源迁店时，实际删除仍按最新门店范围拒绝', async () => {
    const tag = `${formTag} 预检后迁店${stamp}`;
    const id = await createOrder({
      roomId: moneyRoomId,
      storeId: DEMO_IDS.storePudong,
      description: tag,
      collectCost: '13.00',
    });
    const before = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.repairWorkOrder.findUniqueOrThrow({
        where: { id },
        select: { version: true, deletedAt: true, orderStatus: true },
      }),
    );
    const operations = app.get(OperationsService);
    const internal = operations as unknown as {
      assertWorkOrderInScope: (tx: unknown, tenant: unknown, orderId: string) => Promise<void>;
    };
    const originalAssert = internal.assertWorkOrderInScope;
    try {
      // 在门店预检通过之后、实际 updateMany 之前把工单迁到徐汇，并保留旧版本，
      // 专门模拟预检结果过期，验证最终删除条件本身必须复核门店范围。
      internal.assertWorkOrderInScope = async (tx, tenant, orderId) => {
        await originalAssert.call(operations, tx, tenant, orderId);
        if (orderId !== id) return;
        await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (moveTx) => {
          await moveTx.repairWorkOrder.update({
            where: { id },
            data: { storeId: DEMO_IDS.storeXuhui },
          });
        });
      };

      const denied = await req('DELETE', `/api/v1/work-orders/${id}`, { token: tokens.r3 });
      expect(denied.status).toBe(409);
      const after = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUniqueOrThrow({
          where: { id },
          select: { storeId: true, version: true, deletedAt: true, orderStatus: true },
        }),
      );
      expect(after.storeId).toBe(DEMO_IDS.storeXuhui);
      expect(after.deletedAt).toBeNull();
      expect(after.orderStatus).toBe(before.orderStatus);
      expect(after.orderStatus).not.toBe('CANCELLED');
      expect(after.version).toBe(before.version);
    } finally {
      internal.assertWorkOrderInScope = originalAssert;
    }
  });

  it('清单8 无财务账单创建权限不能入账，有权限入账账单是 200.00 而不是 280.00', async () => {
    await switchScope(tokens.r2, { mode: 'COMPANY' });
    const blocked = await req('POST', `/api/v1/work-orders/${orderA.id}/post-to-finance`, {
      token: tokens.r6,
      body: { tradeDate: '2026-11-28', version: orderA.version },
    });
    expect(blocked.status).toBe(403);
    const freshId = await createOrder({
      roomId: moneyRoomId,
      storeId: DEMO_IDS.storePudong,
      description: `测试-勿用 入账${stamp}`,
      collectCost: '200.00',
      partsCost: '80.00',
      responsibility: 'TENANT',
    });
    let version = 1;
    for (const nextStatus of ['DISPATCHED', 'IN_PROGRESS', 'COMPLETED_WAIT_CONFIRM'] as const) {
      const moved = await req('POST', `/api/v1/work-orders/${freshId}/transition`, {
        token: adminToken,
        body: { nextStatus, version },
      });
      expect(moved.status).toBe(200);
      version = (moved.json?.data as { version: number }).version;
    }
    const afterDispatch = rowsOf(
      await listOrders(adminToken, `keyword=${encodeURIComponent(`测试-勿用 入账${stamp}`)}`),
    )[0];
    expect(afterDispatch?.taskClaimLabel).toBe('已领取');
    expect(afterDispatch?.dispatchedAt).toBeNull();
    const visited = await req('PATCH', `/api/v1/work-orders/${freshId}`, {
      token: adminToken,
      body: {
        tenantCommentText: '回访完成',
        visitRatingAt: '2026-11-28T02:00:00.000Z',
        dispatchedAt: '2026-11-28T01:00:00.000Z',
        version,
      },
    });
    expect(visited.status).toBe(200);
    version = (visited.json?.data as { version: number }).version;
    const posted = await req('POST', `/api/v1/work-orders/${freshId}/post-to-finance`, {
      token: tokens.r2,
      body: { tradeDate: '2026-11-28', version },
    });
    expect(posted.status).toBe(200);
    const postedBody = posted.json?.data as { billAmount: string; financeBillId: string; creditPostStatus: string };
    expect(postedBody.billAmount).toBe('200.00');
    expect(postedBody.creditPostStatus).toBe('POSTED');
    billIds.push(postedBody.financeBillId);
    const detail = await req('GET', `/api/v1/finance/bills/${postedBody.financeBillId}`, { token: adminToken });
    expect(detail.status).toBe(200);
    expect((detail.json?.data as { receivableAmount: string; sourceType: string }).receivableAmount).toBe('200.00');
    expect((detail.json?.data as { sourceType: string }).sourceType).toBe('WORK_ORDER');
    const ledger = await req(
      'GET',
      `/api/v1/finance/bills?sourceType=WORK_ORDER&keyword=${encodeURIComponent(moneyDoor)}&pageSize=100`,
      { token: adminToken },
    );
    expect(ledger.status).toBe(200);
    const bills = ledger.json?.data as Array<{ id: string; receivableAmount: string }>;
    expect(bills.find((bill) => bill.id === postedBody.financeBillId)?.receivableAmount).toBe('200.00');
    const extraId = await createOrder({
      roomId: moneyRoomId,
      storeId: DEMO_IDS.storePudong,
      description: `测试-勿用 入账${stamp} 追加`,
      collectCost: '10.00',
    });
    const withExtra = await summaryOf(adminToken, `keyword=${encodeURIComponent(`测试-勿用 入账${stamp}`)}`);
    expect(withExtra.collectCost).toBe('210.00');
    expect(withExtra.partsCost).toBe('80.00');
    const removed = await req('DELETE', `/api/v1/work-orders/${extraId}`, { token: adminToken });
    expect(removed.status).toBe(204);
    const afterDelete = await summaryOf(adminToken, `keyword=${encodeURIComponent(`测试-勿用 入账${stamp}`)}`);
    expect(afterDelete.collectCost).toBe('200.00');
    expect(afterDelete.partsCost).toBe('80.00');
    expect(afterDelete.total).toBe(1);
  });

  it('清单9 无工单权限接口 403', async () => {
    const list = await listOrders(tokens.r7, `keyword=${encodeURIComponent(moneyTag)}`);
    expect(list.status).toBe(403);
    const summary = await req('GET', `/api/v1/work-orders/summary?keyword=${encodeURIComponent(moneyTag)}`, {
      token: tokens.r7,
    });
    expect(summary.status).toBe(403);
    const removed = await req('DELETE', `/api/v1/work-orders/${orderC.id}`, { token: tokens.r7 });
    expect(removed.status).toBe(403);
  });

  it('清单10 他店和他公司都读不到浦东工单', async () => {
    const otherStore = await req('PATCH', `/api/v1/work-orders/${orderA.id}`, {
      token: tokens.r8,
      body: { description: '测试-勿用 他店改写', version: orderA.version },
    });
    expect(otherStore.status).toBe(404);
    const otherCompany = await req('PATCH', `/api/v1/work-orders/${orderA.id}`, {
      token: betaToken,
      body: { description: '测试-勿用 他公司改写', version: orderA.version },
    });
    expect(otherCompany.status).toBe(404);
    const betaList = await listOrders(betaToken, `keyword=${encodeURIComponent(moneyTag)}`);
    expect(betaList.status).toBe(200);
    expect(rowsOf(betaList)).toEqual([]);
    const still = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(`${moneyTag} 维修A`)}`))[0];
    expect(still?.collectCost).toBe('200.00');
    expect(still?.description).toContain('维修A');
  });

  it('清单11 导出与列表同一口径，无金额权限不能导出明文', async () => {
    await switchScope(adminToken, { mode: 'COMPANY' });
    const visible = await reqBinary(
      `/api/v1/work-orders/export?kind=REPAIR&keyword=${encodeURIComponent(moneyTag)}`,
      adminToken,
    );
    expect(visible.status).toBe(200);
    const visibleSheet = XLSX.utils.sheet_to_csv(XLSX.read(visible.buffer, { type: 'buffer' }).Sheets['第1页'] as XLSX.WorkSheet);
    expect(visibleSheet).toContain('200.00');
    expect(visibleSheet).toContain('150.50');
    expect(visibleSheet).toContain('80.00');
    expect(visibleSheet).toContain('维修编号');
    const hidden = await reqBinary(
      `/api/v1/work-orders/export?kind=REPAIR&keyword=${encodeURIComponent(moneyTag)}`,
      tokens.r6,
    );
    expect(hidden.status).toBe(200);
    const hiddenSheet = XLSX.utils.sheet_to_csv(XLSX.read(hidden.buffer, { type: 'buffer' }).Sheets['第1页'] as XLSX.WorkSheet);
    expect(hiddenSheet).toContain('***');
    expect(hiddenSheet.includes('200.00')).toBe(false);
    expect(hiddenSheet.includes('150.50')).toBe(false);
    expect(hiddenSheet.includes('80.00')).toBe(false);
    await switchScope(tokens.r2, { mode: 'STORE', storeId: DEMO_IDS.storePudong });
    const scoped = await reqBinary(
      `/api/v1/work-orders/export?keyword=${encodeURIComponent(scopeTag)}`,
      tokens.r2,
    );
    expect(scoped.status).toBe(200);
    const scopedSheet = XLSX.utils.sheet_to_csv(XLSX.read(scoped.buffer, { type: 'buffer' }).Sheets['第1页'] as XLSX.WorkSheet);
    expect(scopedSheet).toContain('11.00');
    expect(scopedSheet.includes('22.00')).toBe(false);
    const denied = await req('GET', `/api/v1/work-orders/export?keyword=${encodeURIComponent(moneyTag)}`, {
      token: tokens.r7,
    });
    expect(denied.status).toBe(403);
  });

  it('员工报修只计 PC 与 APP，微信报修单独计数', async () => {
    const tag = `测试-勿用 来源${stamp}`;
    await createOrder({
      roomId: moneyRoomId,
      storeId: DEMO_IDS.storePudong,
      source: 'WECHAT_TENANT',
      description: `${tag} 微信`,
      collectCost: '3.00',
    });
    await createOrder({
      roomId: moneyRoomId,
      storeId: DEMO_IDS.storePudong,
      source: 'PC',
      description: `${tag} 员工`,
      collectCost: '4.00',
    });
    const summary = await summaryOf(adminToken, `keyword=${encodeURIComponent(tag)}`);
    expect(summary.wechatCount).toBe(1);
    expect(summary.staffReportCount).toBe(1);
    expect(summary.collectCost).toBe('7.00');
  });

  it('R6 打开工作台时维修保洁计数仍是有限数字', async () => {
    const overview = await req('GET', '/api/v1/workbench/overview', { token: tokens.r6 });
    expect(overview.status).toBe(200);
    const afterSales = (overview.json?.data as {
      customerAndAfterSales: { repairStatus: Array<{ count: number }>; cleaningStatus: Array<{ count: number }> };
    }).customerAndAfterSales;
    for (const row of [...afterSales.repairStatus, ...afterSales.cleaningStatus]) {
      expect(Number.isFinite(row.count)).toBe(true);
    }
  });

  it('编辑巡房工单不能改成维修或保洁绕过前审，更新接口也不改写来源', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 编辑绕过`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: true, repairCreditPost: false });
      const patrolId = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        kind: 'PATROL',
        description: `${tag} 巡房`,
        collectCost: '0.00',
      });
      const patrolRow = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(`${tag} 巡房`)}&pageSize=20`))[0];
      expect(patrolRow?.orderStatus).toBe('SUBMITTED');
      expect(patrolRow?.preAuditStatus).toBe('NOT_REQUIRED');

      const converted = await req('PATCH', `/api/v1/work-orders/${patrolId}`, {
        token: adminToken,
        body: { kind: 'REPAIR', description: `${tag} 改成维修`, version: patrolRow?.version },
      });
      expect(converted.status).toBe(409);
      expect(converted.json?.error?.message).toContain('巡房工单不能直接改为维修或保洁工单');
      const stillPatrol = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id: patrolId },
          select: { kind: true, orderStatus: true, preAuditStatus: true, version: true },
        }),
      );
      expect(stillPatrol?.kind).toBe('PATROL');
      expect(stillPatrol?.orderStatus).toBe('SUBMITTED');
      expect(stillPatrol?.preAuditStatus).toBe('NOT_REQUIRED');
      expect(stillPatrol?.version).toBe(patrolRow?.version);

      // 普通 PC 单提交 source=SYSTEM_AUTO 也不得改写来源。
      const pcId = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        source: 'PC',
        description: `${tag} 来源伪造`,
        collectCost: '0.00',
      });
      const forged = await req('PATCH', `/api/v1/work-orders/${pcId}`, {
        token: adminToken,
        body: { source: 'SYSTEM_AUTO', description: `${tag} 来源伪造已保存`, version: 1 },
      });
      expect(forged.status).toBe(200);
      const pcSource = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({ where: { id: pcId }, select: { source: true } }),
      );
      expect(pcSource?.source).toBe('PC');

      // 真实 SYSTEM_AUTO 的巡房转单，网页编辑不得把它抹成 PC。
      const patrolTask = await req('POST', '/api/v1/patrol/tasks', {
        token: adminToken,
        body: {
          roomId: moneyRoomId,
          roomAddress: `${tag} 来源转单`,
          storeId: DEMO_IDS.storePudong,
          butlerMemberId: memberIds.r5,
          inspectorName: '测试-勿用 巡检员',
          scheduledDate: '2026-11-30',
          remark: `${tag} 来源转单`,
        },
      });
      expect(patrolTask.status).toBe(201);
      const patrolTaskId = (patrolTask.json?.data as { id: string }).id;
      patrolTaskIds.push(patrolTaskId);
      await reportPatrolIssue(patrolTaskId);
      const patrolConverted = await req('POST', `/api/v1/patrol/tasks/${patrolTaskId}/convert-repair`, {
        token: adminToken,
      });
      expect(patrolConverted.status).toBe(200);
      const systemOrderId = (patrolConverted.json?.data as { workOrderId: string }).workOrderId;
      orderIds.push(systemOrderId);
      const edited = await req('PATCH', `/api/v1/work-orders/${systemOrderId}`, {
        token: adminToken,
        body: { source: 'PC', description: `${tag} 来源转单已编辑`, version: 1 },
      });
      expect(edited.status).toBe(200);
      const systemSource = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({ where: { id: systemOrderId }, select: { source: true } }),
      );
      expect(systemSource?.source).toBe('SYSTEM_AUTO');
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('普通状态流转不能直写 POSTED_TO_FINANCE，财务终态只能由实际出账写入', async () => {
    const tag = `${formTag} 财务终态`;
    const id = await createOrder({
      roomId: moneyRoomId,
      storeId: DEMO_IDS.storePudong,
      description: tag,
      collectCost: '12.00',
    });
    const direct = await req('POST', `/api/v1/work-orders/${id}/transition`, {
      token: adminToken,
      body: { nextStatus: 'POSTED_TO_FINANCE', version: 1 },
    });
    expect(direct.status).toBe(409);
    expect(direct.json?.error?.message).toContain('实际出账');
    const afterDirect = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.repairWorkOrder.findUnique({
        where: { id },
        select: { orderStatus: true, creditPostStatus: true, financeBillId: true, version: true },
      }),
    );
    expect(afterDirect?.orderStatus).toBe('SUBMITTED');
    expect(afterDirect?.creditPostStatus).toBe('UNPOSTED');
    expect(afterDirect?.financeBillId).toBeNull();
    expect(afterDirect?.version).toBe(1);

    let version = 1;
    for (const nextStatus of ['DISPATCHED', 'IN_PROGRESS', 'COMPLETED_WAIT_CONFIRM'] as const) {
      const moved = await req('POST', `/api/v1/work-orders/${id}/transition`, {
        token: adminToken,
        body: { nextStatus, version },
      });
      expect(moved.status).toBe(200);
      version = (moved.json?.data as { version: number }).version;
    }
    const fromCompleted = await req('POST', `/api/v1/work-orders/${id}/transition`, {
      token: adminToken,
      body: { nextStatus: 'POSTED_TO_FINANCE', version },
    });
    expect(fromCompleted.status).toBe(409);
    expect(fromCompleted.json?.error?.message).toContain('实际出账');
    const finalRow = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.repairWorkOrder.findUnique({
        where: { id },
        select: { orderStatus: true, creditPostStatus: true, financeBillId: true },
      }),
    );
    expect(finalRow?.orderStatus).toBe('COMPLETED_WAIT_CONFIRM');
    expect(finalRow?.creditPostStatus).toBe('UNPOSTED');
    expect(finalRow?.financeBillId).toBeNull();
  });

  it('入账审批前复核当前工单：取消后批准与驳回都不生成账单、不倒退已入账', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 取消后出账`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: true });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '50.00',
      });
      const applied = await req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
        token: adminToken,
        body: { version: 1 },
      });
      expect(applied.status).toBe(200);
      const approvalId = (applied.json?.data as { approvalId: string }).approvalId;
      const orderNo = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0]?.orderNo as string;
      const afterApply = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0];
      expect(afterApply?.creditPostStatus).toBe('PENDING_POST');
      const cancelled = await req('POST', `/api/v1/work-orders/${id}/transition`, {
        token: adminToken,
        body: { nextStatus: 'CANCELLED', version: afterApply?.version },
      });
      expect(cancelled.status).toBe(200);
      // 模拟升级前未撤回的待批实例：工单已取消但审批实例仍是 PENDING。
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.approvalInstance.update({
          where: { id: approvalId },
          data: { auditStatus: 'PENDING', decidedAt: null, version: 1 },
        });
      });
      const approve = await req('POST', `/api/v1/approvals/${approvalId}/decision`, {
        token: adminToken,
        body: { decision: 'APPROVE', version: 1 },
      });
      expect(approve.status).toBe(409);
      expect(approve.json?.error?.message).toContain('已回滚');
      const afterApprove = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: { orderStatus: true, creditPostStatus: true, financeBillId: true },
        }),
      );
      expect(afterApprove?.orderStatus).toBe('CANCELLED');
      // 取消时已在同一事务收结入账申请，PENDING_POST 必须清为 WAIVED。
      expect(afterApprove?.creditPostStatus).toBe('WAIVED');
      expect(afterApprove?.financeBillId).toBeNull();
      expect(await billsForOrder(orderNo)).toHaveLength(0);

      const reject = await req('POST', `/api/v1/approvals/${approvalId}/decision`, {
        token: adminToken,
        body: { decision: 'REJECT', version: 1 },
      });
      expect(reject.status).toBe(409);
      expect(reject.json?.error?.message).toContain('已回滚');
      const afterReject = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: { orderStatus: true, creditPostStatus: true, financeBillId: true },
        }),
      );
      expect(afterReject?.creditPostStatus).toBe('WAIVED');
      expect(await billsForOrder(orderNo)).toHaveLength(0);
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('待前审工单残留待批入账实例时，批准整体回滚且不建账单', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 待前审残留`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: true, repairCreditPost: true });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '88.00',
      });
      const row = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0];
      expect(row?.orderStatus).toBe('PRE_AUDIT_PENDING');
      expect(row?.preAuditStatus).toBe('PENDING');
      const staleApprovalId = randomUUID();
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.repairWorkOrder.update({
          where: { id },
          data: { creditPostStatus: 'PENDING_POST', version: { increment: 1 } },
        });
        await tx.approvalInstance.create({
          data: {
            id: staleApprovalId,
            companyId: DEMO_IDS.companyAlpha,
            approvalNo: `SP-GDZ-${stamp}-${randomUUID().slice(0, 3).toUpperCase()}`,
            bizScene: 'REPAIR_CREDIT_POST',
            bizEntityType: 'RepairWorkOrder',
            bizEntityId: id,
            requiredAuthCode: 'approval:business:decide',
            storeId: DEMO_IDS.storePudong,
            applicantMemberId: DEMO_IDS.memberAlphaAdmin,
            auditStatus: 'PENDING',
            payloadSnapshot: {
              orderNo: row?.orderNo,
              billAmount: '88.00',
              direction: 'RECEIVABLE',
              creditPostApprovalId: staleApprovalId,
            },
          },
        });
      });
      const approved = await req('POST', `/api/v1/approvals/${staleApprovalId}/decision`, {
        token: adminToken,
        body: { decision: 'APPROVE', version: 1 },
      });
      expect(approved.status).toBe(409);
      expect(approved.json?.error?.message).toContain('已回滚');
      const unchanged = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: { orderStatus: true, preAuditStatus: true, creditPostStatus: true, financeBillId: true },
        }),
      );
      expect(unchanged?.orderStatus).toBe('PRE_AUDIT_PENDING');
      expect(unchanged?.preAuditStatus).toBe('PENDING');
      expect(unchanged?.creditPostStatus).toBe('PENDING_POST');
      expect(unchanged?.financeBillId).toBeNull();
      expect(await billsForOrder(row?.orderNo as string)).toHaveLength(0);
      const stillPending = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.approvalInstance.findUnique({ where: { id: staleApprovalId }, select: { auditStatus: true } }),
      );
      expect(stillPending?.auditStatus).toBe('PENDING');
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('重复申请被拒绝，后一实例驳回已入账单时整体回滚且保持 POSTED', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 重复入账`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: true });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '60.00',
      });
      const applied = await req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
        token: adminToken,
        body: { version: 1 },
      });
      expect(applied.status).toBe(200);
      const firstApprovalId = (applied.json?.data as { approvalId: string }).approvalId;
      const row = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0];
      const orderNo = row?.orderNo as string;
      const secondApply = await req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
        token: adminToken,
        body: { version: row?.version },
      });
      expect(secondApply.status).toBe(409);
      expect(secondApply.json?.error?.message).toContain('待审批的入账申请');

      const approved = await req('POST', `/api/v1/approvals/${firstApprovalId}/decision`, {
        token: adminToken,
        body: { decision: 'APPROVE', version: 1 },
      });
      expect(approved.status).toBe(200);
      const postedOrder = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: { orderStatus: true, creditPostStatus: true, financeBillId: true, version: true },
        }),
      );
      expect(postedOrder?.orderStatus).toBe('POSTED_TO_FINANCE');
      expect(postedOrder?.creditPostStatus).toBe('POSTED');
      expect(postedOrder?.financeBillId).toBeTruthy();
      expect(await billsForOrder(orderNo)).toHaveLength(1);

      // 模拟升级前残留的第二个待批实例：驳回不得把已入账的 POSTED 改成 WAIVED。
      const duplicateApprovalId = randomUUID();
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.approvalInstance.create({
          data: {
            id: duplicateApprovalId,
            companyId: DEMO_IDS.companyAlpha,
            approvalNo: `SP-GDZ-DUP-${stamp}-${randomUUID().slice(0, 3).toUpperCase()}`,
            bizScene: 'REPAIR_CREDIT_POST',
            bizEntityType: 'RepairWorkOrder',
            bizEntityId: id,
            requiredAuthCode: 'approval:business:decide',
            storeId: DEMO_IDS.storePudong,
            applicantMemberId: DEMO_IDS.memberAlphaAdmin,
            auditStatus: 'PENDING',
            payloadSnapshot: {
              orderNo,
              billAmount: '60.00',
              direction: 'RECEIVABLE',
              creditPostApprovalId: duplicateApprovalId,
            },
          },
        });
      });
      const rejected = await req('POST', `/api/v1/approvals/${duplicateApprovalId}/decision`, {
        token: adminToken,
        body: { decision: 'REJECT', version: 1 },
      });
      expect(rejected.status).toBe(409);
      expect(rejected.json?.error?.message).toContain('已回滚');
      const afterReject = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: { orderStatus: true, creditPostStatus: true, financeBillId: true },
        }),
      );
      expect(afterReject?.orderStatus).toBe('POSTED_TO_FINANCE');
      expect(afterReject?.creditPostStatus).toBe('POSTED');
      expect(afterReject?.financeBillId).toBe(postedOrder?.financeBillId);
      expect(await billsForOrder(orderNo)).toHaveLength(1);
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('并发直接入账同一版本只允许一张账单，未命中的事务整体回滚', async () => {
    const tag = `${formTag} 并发入账`;
    const id = await createOrder({
      roomId: moneyRoomId,
      storeId: DEMO_IDS.storePudong,
      description: tag,
      collectCost: '70.00',
    });
    const row = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0];
    const orderNo = row?.orderNo as string;
    const [first, second] = await Promise.all([
      req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
        token: adminToken,
        body: { version: row?.version },
      }),
      req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
        token: adminToken,
        body: { version: row?.version },
      }),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    const posted = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.repairWorkOrder.findUnique({
        where: { id },
        select: { orderStatus: true, creditPostStatus: true, financeBillId: true },
      }),
    );
    expect(posted?.orderStatus).toBe('POSTED_TO_FINANCE');
    expect(posted?.creditPostStatus).toBe('POSTED');
    expect(posted?.financeBillId).toBeTruthy();
    const bills = await billsForOrder(orderNo);
    expect(bills).toHaveLength(1);
    expect(Number(bills[0]?.receivableAmount)).toBe(70);
  });

  it('并发通过和驳回同一前审实例只保留一方结果，审批与工单状态一致', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 并发前审`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: true, repairCreditPost: false });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '0.00',
      });
      const row = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0];
      const approvalId = row?.preAuditApprovalId as string;
      const version = row?.preAuditApprovalVersion as number;
      const [approve, reject] = await Promise.all([
        req('POST', `/api/v1/approvals/${approvalId}/decision`, {
          token: adminToken,
          body: { decision: 'APPROVE', version },
        }),
        req('POST', `/api/v1/approvals/${approvalId}/decision`, {
          token: adminToken,
          body: { decision: 'REJECT', version },
        }),
      ]);
      expect([approve.status, reject.status].sort()).toEqual([200, 409]);
      const finalOrder = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: { orderStatus: true, preAuditStatus: true },
        }),
      );
      const finalApproval = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.approvalInstance.findUnique({
          where: { id: approvalId },
          select: { auditStatus: true, steps: { select: { id: true } } },
        }),
      );
      if (finalApproval?.auditStatus === 'APPROVED') {
        expect(finalOrder?.orderStatus).toBe('SUBMITTED');
        expect(finalOrder?.preAuditStatus).toBe('APPROVED');
      } else {
        expect(finalApproval?.auditStatus).toBe('REJECTED');
        expect(finalOrder?.orderStatus).toBe('CANCELLED');
        expect(finalOrder?.preAuditStatus).toBe('REJECTED');
      }
      expect(finalApproval?.steps).toHaveLength(1);
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('待前审期间不能换店，旧店审批人无法决定新店工单', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 待审换店`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: true, repairCreditPost: false });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '20.00',
      });
      const row = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0];
      const moved = await req('PATCH', `/api/v1/work-orders/${id}`, {
        token: adminToken,
        body: { roomId: xuhuiRoomId, version: row?.version },
      });
      expect(moved.status).toBe(409);
      expect(moved.json?.error?.message).toContain('不能更换门店');
      const unchanged = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: { roomId: true, storeId: true, orderStatus: true, preAuditStatus: true },
        }),
      );
      expect(unchanged?.roomId).toBe(moneyRoomId);
      expect(unchanged?.storeId).toBe(DEMO_IDS.storePudong);
      expect(unchanged?.orderStatus).toBe('PRE_AUDIT_PENDING');
      expect(unchanged?.preAuditStatus).toBe('PENDING');
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('编辑管家、派单执行人与巡房转单复用本店在职未停用校验', async () => {
    const originalGate = await readAuditGatePayload();
    const originalMember = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.companyMember.findUnique({
        where: { id: memberIds.r9 },
        select: { storeId: true, employmentStatus: true, isDisabled: true },
      }),
    );
    const tag = `${formTag} 人员校验`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: false });
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.companyMember.update({
          where: { id: memberIds.r9 },
          data: { storeId: DEMO_IDS.storeXuhui, employmentStatus: 'ACTIVE', isDisabled: false },
        });
      });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '10.00',
      });
      const row = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0];
      const butler = await req('PATCH', `/api/v1/work-orders/${id}`, {
        token: adminToken,
        body: { butlerMemberId: memberIds.r9, version: row?.version },
      });
      expect(butler.status).toBe(404);
      expect(butler.json?.error?.message).toBe('工单管家不存在、已调店或已停用');

      const assignee = await req('POST', `/api/v1/work-orders/${id}/transition`, {
        token: adminToken,
        body: { nextStatus: 'DISPATCHED', assigneeMemberId: memberIds.r9, version: row?.version },
      });
      expect(assignee.status).toBe(404);
      expect(assignee.json?.error?.message).toBe('指派维修人员不存在、已调店或已停用');
      const stillSubmitted = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: { orderStatus: true, butlerMemberId: true, assigneeMemberId: true },
        }),
      );
      expect(stillSubmitted?.orderStatus).toBe('SUBMITTED');
      expect(stillSubmitted?.butlerMemberId).toBeNull();
      expect(stillSubmitted?.assigneeMemberId).toBeNull();

      const patrolTask = await req('POST', '/api/v1/patrol/tasks', {
        token: adminToken,
        body: {
          roomId: moneyRoomId,
          roomAddress: `${tag} 巡房`,
          storeId: DEMO_IDS.storePudong,
          butlerMemberId: memberIds.r5,
          inspectorName: '测试-勿用 巡检员',
          scheduledDate: '2026-11-30',
          remark: `${tag} 转单人员`,
        },
      });
      expect(patrolTask.status).toBe(201);
      const patrolTaskId = (patrolTask.json?.data as { id: string }).id;
      patrolTaskIds.push(patrolTaskId);
      await reportPatrolIssue(patrolTaskId);
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.patrolTask.update({
          where: { id: patrolTaskId },
          data: { butlerMemberId: memberIds.r9 },
        });
      });
      const converted = await req('POST', `/api/v1/patrol/tasks/${patrolTaskId}/convert-repair`, {
        token: adminToken,
      });
      expect(converted.status).toBe(404);
      expect(converted.json?.error?.message).toBe('工单管家不存在、已调店或已停用');
      const failedTask = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.patrolTask.findUnique({ where: { id: patrolTaskId }, select: { convertedWorkOrderId: true } }),
      );
      expect(failedTask?.convertedWorkOrderId).toBeNull();
    } finally {
      await putAuditGatePayload(originalGate);
      if (originalMember) {
        await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
          await tx.companyMember.update({
            where: { id: memberIds.r9 },
            data: {
              storeId: originalMember.storeId,
              employmentStatus: originalMember.employmentStatus,
              isDisabled: originalMember.isDisabled,
            },
          });
        });
      }
    }
  });

  it('待入账申请与换店 PATCH 并发时不会出现已换店工单仍挂旧店实例', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 并发换店`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: true });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '200.00',
      });
      const row = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0];
      const [moved, applied] = await Promise.all([
        req('PATCH', `/api/v1/work-orders/${id}`, {
          token: adminToken,
          body: { roomId: xuhuiRoomId, version: row?.version },
        }),
        req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
          token: adminToken,
          body: { version: row?.version },
        }),
      ]);
      // 同一版本只能有一方成功，不能既换店又提交入账申请。
      expect([moved.status, applied.status].filter((status) => status === 200)).toHaveLength(1);
      const after = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: {
            storeId: true,
            roomId: true,
            orderStatus: true,
            creditPostStatus: true,
            creditPostApprovalId: true,
            financeBillId: true,
          },
        }),
      );
      const orderNo = row?.orderNo as string;
      if (applied.status === 200) {
        expect(moved.status).toBe(409);
        expect(after?.storeId).toBe(DEMO_IDS.storePudong);
        expect(after?.roomId).toBe(moneyRoomId);
        expect(after?.creditPostStatus).toBe('PENDING_POST');
        const approvalId = (applied.json?.data as { approvalId: string }).approvalId;
        expect(after?.creditPostApprovalId).toBe(approvalId);
        const instance = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
          tx.approvalInstance.findUnique({ where: { id: approvalId }, select: { storeId: true, auditStatus: true } }),
        );
        expect(instance?.storeId).toBe(DEMO_IDS.storePudong);
        const approved = await req('POST', `/api/v1/approvals/${approvalId}/decision`, {
          token: adminToken,
          body: { decision: 'APPROVE', version: 1 },
        });
        expect(approved.status).toBe(200);
        const bill = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
          tx.financeBill.findFirst({
            where: { billTerm: { contains: orderNo }, deletedAt: null },
            select: { storeId: true, roomId: true, receivableAmount: true },
          }),
        );
        expect(bill?.storeId).toBe(DEMO_IDS.storePudong);
        expect(bill?.roomId).toBe(moneyRoomId);
        expect(Number(bill?.receivableAmount)).toBe(200);
      } else {
        expect(moved.status).toBe(200);
        expect(applied.status).toBe(409);
        expect(after?.storeId).toBe(DEMO_IDS.storeXuhui);
        expect(after?.roomId).toBe(xuhuiRoomId);
        expect(after?.creditPostStatus).toBe('UNPOSTED');
        expect(after?.creditPostApprovalId).toBeNull();
        expect(await billsForOrder(orderNo)).toHaveLength(0);
        const instances = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
          tx.approvalInstance.count({
            where: {
              bizScene: 'REPAIR_CREDIT_POST',
              bizEntityType: 'RepairWorkOrder',
              bizEntityId: id,
            },
          }),
        );
        expect(instances).toBe(0);
      }
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('审批实例门店与工单门店不一致时整笔回滚且不生成账单', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 审批错店`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: true });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '33.00',
      });
      const applied = await req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
        token: adminToken,
        body: { version: 1 },
      });
      expect(applied.status).toBe(200);
      const approvalId = (applied.json?.data as { approvalId: string }).approvalId;
      // 模拟升级前已错位的数据：工单被移到他店，但旧店实例仍可被决定。
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.repairWorkOrder.update({
          where: { id },
          data: { storeId: DEMO_IDS.storeXuhui, roomId: xuhuiRoomId, version: { increment: 1 } },
        });
      });
      const approved = await req('POST', `/api/v1/approvals/${approvalId}/decision`, {
        token: adminToken,
        body: { decision: 'APPROVE', version: 1 },
      });
      expect(approved.status).toBe(409);
      expect(approved.json?.error?.message).toContain('门店不一致');
      const orderNo = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0]?.orderNo as string;
      expect(await billsForOrder(orderNo)).toHaveLength(0);
      const after = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: { creditPostStatus: true, financeBillId: true },
        }),
      );
      expect(after?.creditPostStatus).toBe('PENDING_POST');
      expect(after?.financeBillId).toBeNull();
      const approval = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.approvalInstance.findUnique({ where: { id: approvalId }, select: { auditStatus: true, version: true } }),
      );
      expect(approval?.auditStatus).toBe('PENDING');
      expect(approval?.version).toBe(1);
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('旧实例 PENDING 与另一实例 IN_REVIEW 共存时批准和驳回都整体回滚', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 旧实例共存`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: true });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '44.00',
      });
      const applied = await req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
        token: adminToken,
        body: { version: 1 },
      });
      expect(applied.status).toBe(200);
      const oldApprovalId = (applied.json?.data as { approvalId: string }).approvalId;
      const row = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0];
      const orderNo = row?.orderNo as string;
      const otherApprovalId = randomUUID();
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        // 旧数据没有记录当前申请标识；另一实例已转为 IN_REVIEW。
        await tx.repairWorkOrder.update({ where: { id }, data: { creditPostApprovalId: null } });
        await tx.approvalInstance.create({
          data: {
            id: otherApprovalId,
            companyId: DEMO_IDS.companyAlpha,
            approvalNo: `SP-GDZ-OLD-${stamp}-${randomUUID().slice(0, 3).toUpperCase()}`,
            bizScene: 'REPAIR_CREDIT_POST',
            bizEntityType: 'RepairWorkOrder',
            bizEntityId: id,
            requiredAuthCode: 'approval:business:decide',
            storeId: DEMO_IDS.storePudong,
            applicantMemberId: DEMO_IDS.memberAlphaAdmin,
            auditStatus: 'IN_REVIEW',
            payloadSnapshot: {
              orderNo,
              billAmount: '44.00',
              direction: 'RECEIVABLE',
              responsibility: 'TENANT',
              roomId: moneyRoomId,
              storeId: DEMO_IDS.storePudong,
              collectCost: '44.00',
              partsCost: '0.00',
              creditPostApprovalId: otherApprovalId,
            },
          },
        });
      });
      for (const decision of ['APPROVE', 'REJECT'] as const) {
        const decided = await req('POST', `/api/v1/approvals/${oldApprovalId}/decision`, {
          token: adminToken,
          body: { decision, version: 1 },
        });
        expect(decided.status).toBe(409);
        expect(decided.json?.error?.message).toContain('无法唯一识别');
        const after = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
          tx.repairWorkOrder.findUnique({
            where: { id },
            select: { orderStatus: true, creditPostStatus: true, creditPostApprovalId: true, financeBillId: true },
          }),
        );
        expect(after?.orderStatus).toBe('SUBMITTED');
        expect(after?.creditPostStatus).toBe('PENDING_POST');
        expect(after?.creditPostApprovalId).toBeNull();
        expect(after?.financeBillId).toBeNull();
        expect(await billsForOrder(orderNo)).toHaveLength(0);
        const oldApproval = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
          tx.approvalInstance.findUnique({ where: { id: oldApprovalId }, select: { auditStatus: true, version: true } }),
        );
        expect(oldApproval?.auditStatus).toBe('PENDING');
        expect(oldApproval?.version).toBe(1);
        const otherApproval = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
          tx.approvalInstance.findUnique({ where: { id: otherApprovalId }, select: { auditStatus: true } }),
        );
        expect(otherApproval?.auditStatus).toBe('IN_REVIEW');
      }
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('历史回填按申请快照绑定当前实例，金额不符的旧单不能抢先出账', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 历史回填`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: true });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '60.00',
      });
      const orderNo = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0]?.orderNo as string;
      const currentSnapshot = await creditPostSnapshot(id);
      const staleSnapshot = await creditPostSnapshot(id, { billAmount: '100.00', collectCost: '100.00' });
      const subject = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.feeSubject.findFirst({
          where: { companyId: DEMO_IDS.companyAlpha, groupCode: '121', subjectCode: 'repair_charge' },
          select: { id: true },
        }),
      );
      expect(subject?.id).toBeTruthy();
      const staleApprovalId = randomUUID();
      await createCreditPostApprovalForOrder({
        id: staleApprovalId,
        orderId: id,
        storeId: DEMO_IDS.storePudong,
        snapshot: { ...staleSnapshot, creditPostApprovalId: staleApprovalId },
        submittedAt: new Date(Date.now() - 60_000),
      });
      const currentApprovalId = randomUUID();
      await createCreditPostApprovalForOrder({
        id: currentApprovalId,
        orderId: id,
        storeId: DEMO_IDS.storePudong,
        snapshot: {
          ...currentSnapshot,
          creditPostApprovalId: currentApprovalId,
          tradeDate: '2026-11-30',
          feeSubjectId: subject?.id,
        },
      });
      // 模拟历史回填结果：金额与当前工单一致的 B 被绑定，更早提交但金额为 100 的 A 保持未绑定。
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.repairWorkOrder.update({
          where: { id },
          data: { creditPostStatus: 'PENDING_POST', creditPostApprovalId: currentApprovalId, version: { increment: 1 } },
        });
      });

      const staleApproved = await req('POST', `/api/v1/approvals/${staleApprovalId}/decision`, {
        token: adminToken,
        body: { decision: 'APPROVE', version: 1 },
      });
      expect(staleApproved.status).toBe(409);
      expect(staleApproved.json?.error?.message).toContain('责任方、金额或房间已变化');
      expect(await billsForOrder(orderNo)).toHaveLength(0);

      const approved = await req('POST', `/api/v1/approvals/${currentApprovalId}/decision`, {
        token: adminToken,
        body: { decision: 'APPROVE', version: 1 },
      });
      expect(approved.status).toBe(200);
      const bills = await billsForOrder(orderNo);
      expect(bills).toHaveLength(1);
      expect(bills[0].receivableAmount.toFixed(2)).toBe('60.00');
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('历史快照缺少金额或申请身份不符时审批整笔回滚，不按唯一待批猜测', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 快照缺失`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: true });
      const missingId = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: `${tag} 缺金额`,
        collectCost: '60.00',
      });
      const missingOrderNo = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(`${tag} 缺金额`)}`))[0]
        ?.orderNo as string;
      const missingSnapshot = await creditPostSnapshot(missingId);
      delete missingSnapshot.billAmount;
      const missingApprovalId = randomUUID();
      await createCreditPostApprovalForOrder({
        id: missingApprovalId,
        orderId: missingId,
        storeId: DEMO_IDS.storePudong,
        snapshot: { ...missingSnapshot, creditPostApprovalId: missingApprovalId },
      });
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.repairWorkOrder.update({
          where: { id: missingId },
          data: { creditPostStatus: 'PENDING_POST', creditPostApprovalId: missingApprovalId, version: { increment: 1 } },
        });
      });
      const missingApproved = await req('POST', `/api/v1/approvals/${missingApprovalId}/decision`, {
        token: adminToken,
        body: { decision: 'APPROVE', version: 1 },
      });
      expect(missingApproved.status).toBe(409);
      expect(missingApproved.json?.error?.message).toContain('缺少金额');
      expect(await billsForOrder(missingOrderNo)).toHaveLength(0);
      const missingOrder = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id: missingId },
          select: { creditPostStatus: true, creditPostApprovalId: true, financeBillId: true },
        }),
      );
      expect(missingOrder).toEqual({
        creditPostStatus: 'PENDING_POST',
        creditPostApprovalId: missingApprovalId,
        financeBillId: null,
      });

      const copyId = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: `${tag} 身份不符`,
        collectCost: '60.00',
      });
      const copyOrderNo = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(`${tag} 身份不符`)}`))[0]
        ?.orderNo as string;
      const copiedApprovalId = randomUUID();
      const copySnapshot = await creditPostSnapshot(copyId, { creditPostApprovalId: randomUUID() });
      await createCreditPostApprovalForOrder({
        id: copiedApprovalId,
        orderId: copyId,
        storeId: DEMO_IDS.storePudong,
        snapshot: copySnapshot,
      });
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.repairWorkOrder.update({
          where: { id: copyId },
          data: { creditPostStatus: 'PENDING_POST', creditPostApprovalId: copiedApprovalId, version: { increment: 1 } },
        });
      });
      const copiedApproved = await req('POST', `/api/v1/approvals/${copiedApprovalId}/decision`, {
        token: adminToken,
        body: { decision: 'APPROVE', version: 1 },
      });
      expect(copiedApproved.status).toBe(409);
      expect(copiedApproved.json?.error?.message).toContain('身份与本次审批实例不一致');
      expect(await billsForOrder(copyOrderNo)).toHaveLength(0);
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('驳回 A 后改价重提 C，旧单 B 不能接管 C', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 旧单接管`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: true });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '100.00',
      });
      const appliedA = await req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
        token: adminToken,
        body: { version: 1 },
      });
      expect(appliedA.status).toBe(200);
      const approvalA = (appliedA.json?.data as { approvalId: string }).approvalId;
      const rejectedA = await req('POST', `/api/v1/approvals/${approvalA}/decision`, {
        token: adminToken,
        body: { decision: 'REJECT', version: 1 },
      });
      expect(rejectedA.status).toBe(200);
      const afterReject = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0];
      const changed = await req('PATCH', `/api/v1/work-orders/${id}`, {
        token: adminToken,
        body: { collectCost: '60.00', version: afterReject.version },
      });
      expect(changed.status).toBe(200);
      const appliedC = await req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
        token: adminToken,
        body: { version: (changed.json?.data as { version: number }).version },
      });
      expect(appliedC.status).toBe(200);
      const approvalC = (appliedC.json?.data as { approvalId: string }).approvalId;
      expect(new Set([approvalA, approvalC]).size).toBe(2);

      // B 是更早提交、但快照也恰好是当前 60 元的旧单；C 已绑定，B 不能凭快照接管。
      const approvalB = randomUUID();
      const snapshotB = await creditPostSnapshot(id, { creditPostApprovalId: approvalB });
      await createCreditPostApprovalForOrder({
        id: approvalB,
        orderId: id,
        storeId: DEMO_IDS.storePudong,
        snapshot: snapshotB,
        submittedAt: new Date(Date.now() - 120_000),
      });
      const approvedB = await req('POST', `/api/v1/approvals/${approvalB}/decision`, {
        token: adminToken,
        body: { decision: 'APPROVE', version: 1 },
      });
      expect(approvedB.status).toBe(409);
      expect(approvedB.json?.error?.message).toContain('不是当前待批实例');

      const approvedC = await req('POST', `/api/v1/approvals/${approvalC}/decision`, {
        token: adminToken,
        body: { decision: 'APPROVE', version: 1 },
      });
      expect(approvedC.status).toBe(200);
      const orderNo = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0]?.orderNo as string;
      const bills = await billsForOrder(orderNo);
      expect(bills).toHaveLength(1);
      expect(bills[0].receivableAmount.toFixed(2)).toBe('60.00');
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('待入账审批期间禁止改责任方、费用或房间，绕过编辑后审批也要求重新申请', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 财务字段锁定`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: true });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: `${tag} 责任方`,
        collectCost: '100.00',
      });
      const applied = await req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
        token: adminToken,
        body: { version: 1 },
      });
      expect(applied.status).toBe(200);
      const approvalId = (applied.json?.data as { approvalId: string }).approvalId;
      const appliedRow = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(`${tag} 责任方`)}`))[0];
      const applyVersion = appliedRow?.version as number;
      for (const body of [
        { responsibility: 'COMPANY' as const },
        { collectCost: '999.00' },
        { roomId: phoneRoomId },
        { partsCost: '88.00' },
      ]) {
        const blocked = await req('PATCH', `/api/v1/work-orders/${id}`, {
          token: adminToken,
          body: { ...body, version: applyVersion },
        });
        expect(blocked.status).toBe(409);
        expect(blocked.json?.error?.message).toContain('不可修改责任方、费用或房间');
      }
      const locked = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: {
            roomId: true,
            responsibility: true,
            collectCost: true,
            partsCost: true,
            creditPostStatus: true,
            financeBillId: true,
          },
        }),
      );
      expect(locked?.roomId).toBe(moneyRoomId);
      expect(locked?.responsibility).toBe('TENANT');
      expect(String(locked?.collectCost)).toBe('100');
      expect(String(locked?.partsCost)).toBe('0');
      expect(locked?.creditPostStatus).toBe('PENDING_POST');
      expect(locked?.financeBillId).toBeNull();

      // 绕过编辑直接改库：审批必须按申请快照复核，拒绝混方向出账。
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.repairWorkOrder.update({
          where: { id },
          data: { responsibility: 'COMPANY', version: { increment: 1 } },
        });
      });
      const approved = await req('POST', `/api/v1/approvals/${approvalId}/decision`, {
        token: adminToken,
        body: { decision: 'APPROVE', version: 1 },
      });
      expect(approved.status).toBe(409);
      expect(approved.json?.error?.message).toContain('责任方、金额或房间已变化');
      const orderNo = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(`${tag} 责任方`)}`))[0]
        ?.orderNo as string;
      expect(await billsForOrder(orderNo)).toHaveLength(0);

      // 同责任方下改金额，同样必须在审批时拒绝。
      const amountId = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: `${tag} 金额`,
        collectCost: '66.00',
      });
      const amountApply = await req('POST', `/api/v1/work-orders/${amountId}/post-to-finance`, {
        token: adminToken,
        body: { version: 1 },
      });
      expect(amountApply.status).toBe(200);
      const amountApprovalId = (amountApply.json?.data as { approvalId: string }).approvalId;
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.repairWorkOrder.update({
          where: { id: amountId },
          data: { collectCost: '777.00', version: { increment: 1 } },
        });
      });
      const amountApproved = await req('POST', `/api/v1/approvals/${amountApprovalId}/decision`, {
        token: adminToken,
        body: { decision: 'APPROVE', version: 1 },
      });
      expect(amountApproved.status).toBe(409);
      expect(amountApproved.json?.error?.message).toContain('责任方、金额或房间已变化');
      const amountOrderNo = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(`${tag} 金额`)}`))[0]
        ?.orderNo as string;
      expect(await billsForOrder(amountOrderNo)).toHaveLength(0);
      const amountOrder = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id: amountId },
          select: { creditPostStatus: true, financeBillId: true },
        }),
      );
      expect(amountOrder?.creditPostStatus).toBe('PENDING_POST');
      expect(amountOrder?.financeBillId).toBeNull();

      // 金额计算结果不变但费用明细变化，也必须按申请快照拒绝。
      const feeId = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: `${tag} 费用明细`,
        collectCost: '55.00',
      });
      const feeApply = await req('POST', `/api/v1/work-orders/${feeId}/post-to-finance`, {
        token: adminToken,
        body: { version: 1 },
      });
      expect(feeApply.status).toBe(200);
      const feeApprovalId = (feeApply.json?.data as { approvalId: string }).approvalId;
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.repairWorkOrder.update({
          where: { id: feeId },
          data: { partsCost: '10.00', version: { increment: 1 } },
        });
      });
      const feeApproved = await req('POST', `/api/v1/approvals/${feeApprovalId}/decision`, {
        token: adminToken,
        body: { decision: 'APPROVE', version: 1 },
      });
      expect(feeApproved.status).toBe(409);
      expect(feeApproved.json?.error?.message).toContain('责任方、金额或房间已变化');
      const feeOrderNo = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(`${tag} 费用明细`)}`))[0]
        ?.orderNo as string;
      expect(await billsForOrder(feeOrderNo)).toHaveLength(0);
      const feeOrder = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id: feeId },
          select: { creditPostStatus: true, financeBillId: true },
        }),
      );
      expect(feeOrder?.creditPostStatus).toBe('PENDING_POST');
      expect(feeOrder?.financeBillId).toBeNull();
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('跨店管理员隐式派单与换店后保留人员都按最终门店校验', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 最终人员`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: false });

      const crossStoreId = await createOrder({
        roomId: xuhuiRoomId,
        storeId: DEMO_IDS.storeXuhui,
        description: `${tag} 跨店隐式派单`,
        collectCost: '12.00',
      });
      const crossDispatch = await req('POST', `/api/v1/work-orders/${crossStoreId}/transition`, {
        token: adminToken,
        body: { nextStatus: 'DISPATCHED', version: 1 },
      });
      expect(crossDispatch.status).toBe(404);
      expect(crossDispatch.json?.error?.message).toBe('指派维修人员不存在、已调店或已停用');
      const crossAfter = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id: crossStoreId },
          select: { orderStatus: true, assigneeMemberId: true, dispatcherMemberId: true },
        }),
      );
      expect(crossAfter?.orderStatus).toBe('SUBMITTED');
      expect(crossAfter?.assigneeMemberId).toBeNull();
      expect(crossAfter?.dispatcherMemberId).toBeNull();

      const sameStoreId = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: `${tag} 同店隐式派单`,
        collectCost: '13.00',
      });
      const sameDispatch = await req('POST', `/api/v1/work-orders/${sameStoreId}/transition`, {
        token: adminToken,
        body: { nextStatus: 'DISPATCHED', version: 1 },
      });
      expect(sameDispatch.status).toBe(200);
      const sameAfter = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id: sameStoreId },
          select: { orderStatus: true, assigneeMemberId: true, dispatcherMemberId: true },
        }),
      );
      expect(sameAfter?.orderStatus).toBe('DISPATCHED');
      expect(sameAfter?.assigneeMemberId).toBe(DEMO_IDS.memberAlphaAdmin);
      expect(sameAfter?.dispatcherMemberId).toBe(DEMO_IDS.memberAlphaAdmin);

      const keepId = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: `${tag} 保留执行人`,
        collectCost: '14.00',
        assigneeMemberId: memberIds.r5,
        butlerMemberId: memberIds.r5,
      });
      const keepDispatch = await req('POST', `/api/v1/work-orders/${keepId}/transition`, {
        token: adminToken,
        body: { nextStatus: 'DISPATCHED', version: 1 },
      });
      expect(keepDispatch.status).toBe(200);
      const keepAfter = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id: keepId },
          select: { orderStatus: true, assigneeMemberId: true },
        }),
      );
      expect(keepAfter?.orderStatus).toBe('DISPATCHED');
      expect(keepAfter?.assigneeMemberId).toBe(memberIds.r5);

      const movedId = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: `${tag} 换店保留人员`,
        collectCost: '15.00',
        assigneeMemberId: memberIds.r5,
        butlerMemberId: memberIds.r5,
      });
      const moved = await req('PATCH', `/api/v1/work-orders/${movedId}`, {
        token: adminToken,
        body: { roomId: xuhuiRoomId, version: 1 },
      });
      expect(moved.status).toBe(404);
      expect(moved.json?.error?.message).toBe('工单管家不存在、已调店或已停用');
      const movedAfter = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id: movedId },
          select: {
            roomId: true,
            storeId: true,
            orderStatus: true,
            butlerMemberId: true,
            assigneeMemberId: true,
          },
        }),
      );
      expect(movedAfter?.roomId).toBe(moneyRoomId);
      expect(movedAfter?.storeId).toBe(DEMO_IDS.storePudong);
      expect(movedAfter?.orderStatus).toBe('SUBMITTED');
      expect(movedAfter?.butlerMemberId).toBe(memberIds.r5);
      expect(movedAfter?.assigneeMemberId).toBe(memberIds.r5);
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('已入账工单归档禁止改写费用与责任方，账单金额保持一致', async () => {
    const tag = `${formTag} 已入账归档`;
    const id = await createOrder({
      roomId: moneyRoomId,
      storeId: DEMO_IDS.storePudong,
      description: tag,
      collectCost: '40.00',
      partsCost: '5.00',
    });
    const posted = await req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
      token: adminToken,
      body: { version: 1 },
    });
    expect(posted.status).toBe(200);
    const orderNo = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0]?.orderNo as string;
    const before = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.repairWorkOrder.findUnique({
        where: { id },
        select: {
          orderStatus: true,
          version: true,
          collectCost: true,
          partsCost: true,
          responsibility: true,
          financeBillId: true,
        },
      }),
    );
    expect(before?.orderStatus).toBe('POSTED_TO_FINANCE');
    const billsBefore = await billsForOrder(orderNo);
    expect(billsBefore).toHaveLength(1);
    expect(Number(billsBefore[0]?.receivableAmount)).toBe(40);

    for (const body of [
      { collectCost: '999.00', partsCost: '999.00', responsibility: 'COMPANY' as const },
      { collectCost: '40.00' },
      { partsCost: '5.00' },
      { responsibility: 'TENANT' as const },
    ]) {
      const archived = await req('POST', `/api/v1/work-orders/${id}/transition`, {
        token: adminToken,
        body: { nextStatus: 'CLOSED_ARCHIVED', version: before?.version, ...body },
      });
      expect(archived.status).toBe(409);
      expect(archived.json?.error?.message).toContain('已入账工单归档不可修改');
    }
    const after = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.repairWorkOrder.findUnique({
        where: { id },
        select: {
          orderStatus: true,
          collectCost: true,
          partsCost: true,
          responsibility: true,
          financeBillId: true,
        },
      }),
    );
    expect(after?.orderStatus).toBe('POSTED_TO_FINANCE');
    expect(String(after?.collectCost)).toBe('40');
    expect(String(after?.partsCost)).toBe('5');
    expect(after?.responsibility).toBe('TENANT');
    expect(after?.financeBillId).toBe(before?.financeBillId);
    const billsAfter = await billsForOrder(orderNo);
    expect(billsAfter).toHaveLength(1);
    expect(Number(billsAfter[0]?.receivableAmount)).toBe(40);
  });

  it('待入账工单不得直接归档，取消会收结申请并清掉待批统计', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 待批归档`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: true });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '30.00',
      });
      const completed = await req('POST', `/api/v1/work-orders/${id}/transition`, {
        token: adminToken,
        body: { nextStatus: 'COMPLETED_WAIT_CONFIRM', version: 1 },
      });
      expect(completed.status).toBe(200);
      const completedVersion = (completed.json?.data as { version: number }).version;
      const applied = await req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
        token: adminToken,
        body: { version: completedVersion },
      });
      expect(applied.status).toBe(200);
      const approvalId = (applied.json?.data as { approvalId: string }).approvalId;
      const pendingRow = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0];
      const pendingVersion = pendingRow?.version as number;
      const before = await summaryOf(adminToken, `keyword=${encodeURIComponent(tag)}`);
      expect(before.auditStats.pendingPost).toBe(1);

      const archived = await req('POST', `/api/v1/work-orders/${id}/transition`, {
        token: adminToken,
        body: { nextStatus: 'CLOSED_ARCHIVED', version: pendingVersion },
      });
      expect(archived.status).toBe(409);
      expect(archived.json?.error?.message).toContain('待入账审批期间不能归档');
      const stillPending = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: { orderStatus: true, creditPostStatus: true, creditPostApprovalId: true },
        }),
      );
      expect(stillPending?.orderStatus).toBe('COMPLETED_WAIT_CONFIRM');
      expect(stillPending?.creditPostStatus).toBe('PENDING_POST');
      expect(stillPending?.creditPostApprovalId).toBe(approvalId);

      const cancelled = await req('POST', `/api/v1/work-orders/${id}/transition`, {
        token: adminToken,
        body: { nextStatus: 'CANCELLED', version: pendingVersion },
      });
      expect(cancelled.status).toBe(200);
      const cancelledOrder = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: {
            orderStatus: true,
            creditPostStatus: true,
            creditPostApprovalId: true,
            financeBillId: true,
          },
        }),
      );
      expect(cancelledOrder?.orderStatus).toBe('CANCELLED');
      expect(cancelledOrder?.creditPostStatus).toBe('WAIVED');
      expect(cancelledOrder?.creditPostApprovalId).toBeNull();
      expect(cancelledOrder?.financeBillId).toBeNull();
      const cancelledApproval = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.approvalInstance.findUnique({ where: { id: approvalId }, select: { auditStatus: true } }),
      );
      expect(cancelledApproval?.auditStatus).toBe('CANCELLED');
      const after = await summaryOf(adminToken, `keyword=${encodeURIComponent(tag)}`);
      expect(after.auditStats.pendingPost).toBe(0);
      expect(await billsForOrder(pendingRow?.orderNo as string)).toHaveLength(0);
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('取消待前审工单会收结前审实例并清掉前审待批统计', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 前审取消`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: true, repairCreditPost: false });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '20.00',
      });
      const row = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0];
      expect(row?.orderStatus).toBe('PRE_AUDIT_PENDING');
      expect(row?.preAuditStatus).toBe('PENDING');
      const before = await summaryOf(adminToken, `keyword=${encodeURIComponent(tag)}`);
      expect(before.auditStats.preAuditPending).toBe(1);

      const cancelled = await req('POST', `/api/v1/work-orders/${id}/transition`, {
        token: adminToken,
        body: { nextStatus: 'CANCELLED', version: row?.version },
      });
      expect(cancelled.status).toBe(200);
      const cancelledOrder = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: { orderStatus: true, preAuditStatus: true, creditPostApprovalId: true },
        }),
      );
      expect(cancelledOrder?.orderStatus).toBe('CANCELLED');
      expect(cancelledOrder?.preAuditStatus).toBe('REJECTED');
      expect(cancelledOrder?.creditPostApprovalId).toBeNull();
      const approval = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.approvalInstance.findUnique({
          where: { id: row?.preAuditApprovalId as string },
          select: { auditStatus: true },
        }),
      );
      expect(approval?.auditStatus).toBe('CANCELLED');
      const after = await summaryOf(adminToken, `keyword=${encodeURIComponent(tag)}`);
      expect(after.auditStats.preAuditPending).toBe(0);
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('待入账审批期间完工交差不得改写费用、责任方或覆盖申请快照', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 完工锁费`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: true });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '100.00',
        partsCost: '0.00',
        responsibility: 'TENANT',
      });
      const applied = await req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
        token: adminToken,
        body: { version: 1 },
      });
      expect(applied.status).toBe(200);
      const approvalId = (applied.json?.data as { approvalId: string }).approvalId;
      const appliedRow = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0];
      const applyVersion = appliedRow?.version as number;
      const orderNo = appliedRow?.orderNo as string;
      expect(appliedRow?.creditPostStatus).toBe('PENDING_POST');

      for (const body of [
        { collectCost: '999.00' },
        { partsCost: '88.00' },
        { responsibility: 'COMPANY' as const },
      ]) {
        const blocked = await req('POST', `/api/v1/work-orders/${id}/transition`, {
          token: adminToken,
          body: { nextStatus: 'COMPLETED_WAIT_CONFIRM', version: applyVersion, ...body },
        });
        expect(blocked.status).toBe(409);
        expect(blocked.json?.error?.message).toContain('不可修改责任方、费用或房间');
      }

      const locked = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: {
            orderStatus: true,
            responsibility: true,
            collectCost: true,
            partsCost: true,
            creditPostStatus: true,
            creditPostApprovalId: true,
            financeBillId: true,
            version: true,
          },
        }),
      );
      expect(locked?.orderStatus).toBe('SUBMITTED');
      expect(locked?.responsibility).toBe('TENANT');
      expect(String(locked?.collectCost)).toBe('100');
      expect(String(locked?.partsCost)).toBe('0');
      expect(locked?.creditPostStatus).toBe('PENDING_POST');
      expect(locked?.creditPostApprovalId).toBe(approvalId);
      expect(locked?.financeBillId).toBeNull();
      expect(locked?.version).toBe(applyVersion);
      expect(await billsForOrder(orderNo)).toHaveLength(0);

      // 快照未变，审批仍可按原金额正常出账。
      const approved = await req('POST', `/api/v1/approvals/${approvalId}/decision`, {
        token: adminToken,
        body: { decision: 'APPROVE', version: 1 },
      });
      expect(approved.status).toBe(200);
      const posted = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: { orderStatus: true, creditPostStatus: true, financeBillId: true },
        }),
      );
      expect(posted?.orderStatus).toBe('POSTED_TO_FINANCE');
      expect(posted?.creditPostStatus).toBe('POSTED');
      const bills = await billsForOrder(orderNo);
      expect(bills).toHaveLength(1);
      expect(Number(bills[0]?.receivableAmount)).toBe(100);
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('房源转店后旧店审批人不能再放行或驳回新店工单的前审', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 转店前审`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: true, repairCreditPost: false });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '18.00',
      });
      const row = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0];
      expect(row?.orderStatus).toBe('PRE_AUDIT_PENDING');
      expect(row?.preAuditStatus).toBe('PENDING');
      const approvalId = row?.preAuditApprovalId as string;
      expect(approvalId).toBeTruthy();

      // 模拟房源转店：工单迁到新店，前审实例仍留在原店。
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.repairWorkOrder.update({
          where: { id },
          data: { storeId: DEMO_IDS.storeXuhui, version: { increment: 1 } },
        });
      });

      // r10 是原门店（浦东）审批人，仍能看到原店实例，但不能决定已迁到徐汇的工单。
      const approve = await req('POST', `/api/v1/approvals/${approvalId}/decision`, {
        token: tokens.r10,
        body: { decision: 'APPROVE', version: row?.preAuditApprovalVersion },
      });
      expect(approve.status).toBe(409);
      expect(approve.json?.error?.message).toContain('前置审核决定已回滚');

      const reject = await req('POST', `/api/v1/approvals/${approvalId}/decision`, {
        token: tokens.r10,
        body: { decision: 'REJECT', version: row?.preAuditApprovalVersion },
      });
      expect(reject.status).toBe(409);
      expect(reject.json?.error?.message).toContain('前置审核决定已回滚');

      const after = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: { storeId: true, orderStatus: true, preAuditStatus: true, version: true },
        }),
      );
      expect(after?.storeId).toBe(DEMO_IDS.storeXuhui);
      expect(after?.orderStatus).toBe('PRE_AUDIT_PENDING');
      expect(after?.preAuditStatus).toBe('PENDING');
      expect(after?.version).toBe((row?.version as number) + 1);
      const approval = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.approvalInstance.findUnique({
          where: { id: approvalId },
          select: { storeId: true, auditStatus: true, version: true },
        }),
      );
      expect(approval?.storeId).toBe(DEMO_IDS.storePudong);
      expect(approval?.auditStatus).toBe('PENDING');
      expect(approval?.version).toBe(1);
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('单删与入账并发时不会留下有效账单加已软删的 CANCELLED 工单', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 单删入账并发`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: false });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '45.00',
      });
      const row = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0];
      const orderNo = row?.orderNo as string;
      const [deleted, posted] = await Promise.all([
        req('DELETE', `/api/v1/work-orders/${id}`, { token: adminToken }),
        req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
          token: adminToken,
          body: { version: row?.version },
        }),
      ]);
      expect([deleted.status === 204, posted.status === 200].filter(Boolean)).toHaveLength(1);
      const after = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: {
            deletedAt: true,
            orderStatus: true,
            creditPostStatus: true,
            financeBillId: true,
          },
        }),
      );
      const billCount = (await billsForOrder(orderNo)).length;
      if (posted.status === 200) {
        expect(deleted.status).toBe(409);
        expect(after?.deletedAt).toBeNull();
        expect(after?.orderStatus).toBe('POSTED_TO_FINANCE');
        expect(after?.creditPostStatus).toBe('POSTED');
        expect(after?.financeBillId).toBeTruthy();
        expect(billCount).toBe(1);
      } else {
        expect(deleted.status).toBe(204);
        expect([404, 409]).toContain(posted.status);
        expect(after?.deletedAt).not.toBeNull();
        expect(after?.orderStatus).toBe('CANCELLED');
        expect(after?.financeBillId).toBeNull();
        expect(billCount).toBe(0);
      }
      // 核心不变量：绝不会同时留下有效账单和已软删工单。
      expect(after?.deletedAt != null && after?.financeBillId != null).toBe(false);
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('批删与入账并发时按实际命中行收结，已入账行不计入删除', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 批删入账并发`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: false });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '46.00',
      });
      const row = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0];
      const orderNo = row?.orderNo as string;
      const [batch, posted] = await Promise.all([
        req('POST', '/api/v1/work-orders/batch-delete', {
          token: adminToken,
          body: { orderIds: [id] },
        }),
        req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
          token: adminToken,
          body: { version: row?.version },
        }),
      ]);
      expect(batch.status).toBe(200);
      const batchData = batch.json?.data as { deletedCount: number; skippedPostedCount: number };
      expect([batchData.deletedCount === 1, posted.status === 200].filter(Boolean)).toHaveLength(1);
      const after = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: {
            deletedAt: true,
            orderStatus: true,
            creditPostStatus: true,
            financeBillId: true,
          },
        }),
      );
      const billCount = (await billsForOrder(orderNo)).length;
      if (posted.status === 200) {
        expect(batchData.deletedCount).toBe(0);
        expect(batchData.skippedPostedCount).toBe(1);
        expect(after?.deletedAt).toBeNull();
        expect(after?.orderStatus).toBe('POSTED_TO_FINANCE');
        expect(after?.creditPostStatus).toBe('POSTED');
        expect(after?.financeBillId).toBeTruthy();
        expect(billCount).toBe(1);
      } else {
        expect(batchData.deletedCount).toBe(1);
        expect(batchData.skippedPostedCount).toBe(0);
        expect(after?.deletedAt).not.toBeNull();
        expect(after?.orderStatus).toBe('CANCELLED');
        expect(after?.financeBillId).toBeNull();
        expect(billCount).toBe(0);
      }
      expect(after?.deletedAt != null && after?.financeBillId != null).toBe(false);
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('批删跳过已入账行并只对实际删除的待批行收结实例', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 批删混合`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: true });
      const postedId = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: `${tag} 已入账`,
        collectCost: '31.00',
      });
      // 先关闭入账审批，让第一单直接出账。
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: false });
      const posted = await req('POST', `/api/v1/work-orders/${postedId}/post-to-finance`, {
        token: adminToken,
        body: { version: 1 },
      });
      expect(posted.status).toBe(200);
      const postedNo = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(`${tag} 已入账`)}`))[0]
        ?.orderNo as string;
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: true });
      const pendingId = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: `${tag} 待批`,
        collectCost: '32.00',
      });
      const applied = await req('POST', `/api/v1/work-orders/${pendingId}/post-to-finance`, {
        token: adminToken,
        body: { version: 1 },
      });
      expect(applied.status).toBe(200);
      const approvalId = (applied.json?.data as { approvalId: string }).approvalId;

      const batch = await req('POST', '/api/v1/work-orders/batch-delete', {
        token: adminToken,
        body: { orderIds: [postedId, pendingId] },
      });
      expect(batch.status).toBe(200);
      const data = batch.json?.data as { deletedCount: number; skippedPostedCount: number };
      expect(data.deletedCount).toBe(1);
      expect(data.skippedPostedCount).toBe(1);

      const postedAfter = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id: postedId },
          select: { deletedAt: true, orderStatus: true, creditPostStatus: true, financeBillId: true },
        }),
      );
      expect(postedAfter?.deletedAt).toBeNull();
      expect(postedAfter?.orderStatus).toBe('POSTED_TO_FINANCE');
      expect(postedAfter?.creditPostStatus).toBe('POSTED');
      expect(await billsForOrder(postedNo)).toHaveLength(1);

      const pendingAfter = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id: pendingId },
          select: { deletedAt: true, orderStatus: true, creditPostStatus: true, financeBillId: true },
        }),
      );
      expect(pendingAfter?.deletedAt).not.toBeNull();
      expect(pendingAfter?.orderStatus).toBe('CANCELLED');
      expect(pendingAfter?.creditPostStatus).toBe('WAIVED');
      expect(pendingAfter?.financeBillId).toBeNull();
      const approval = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.approvalInstance.findUnique({ where: { id: approvalId }, select: { auditStatus: true } }),
      );
      expect(approval?.auditStatus).toBe('CANCELLED');
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('审批列表与详情按工单金额权限投影两项费用，工单页无金额者看不到明文', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 审批金额投影`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: true });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '123.45',
        partsCost: '6.78',
      });
      const applied = await req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
        token: adminToken,
        body: { version: 1 },
      });
      expect(applied.status).toBe(200);
      const approvalId = (applied.json?.data as { approvalId: string }).approvalId;

      const maskedList = await req('GET', '/api/v1/approvals?bizScene=REPAIR_CREDIT_POST&pageSize=100', {
        token: tokens.r10,
      });
      expect(maskedList.status).toBe(200);
      const maskedItem = (maskedList.json?.data as Array<{ id: string; payloadSnapshot: Record<string, unknown> }>).find(
        (item) => item.id === approvalId,
      );
      expect(maskedItem?.payloadSnapshot.collectCost).toBe('***');
      expect(maskedItem?.payloadSnapshot.partsCost).toBe('***');

      const maskedDetail = await req('GET', `/api/v1/approvals/${approvalId}`, { token: tokens.r10 });
      expect(maskedDetail.status).toBe(200);
      const maskedSnapshot = (maskedDetail.json?.data as { payloadSnapshot: Record<string, unknown> }).payloadSnapshot;
      expect(maskedSnapshot.collectCost).toBe('***');
      expect(maskedSnapshot.partsCost).toBe('***');

      // 同一名员工在工单列表也只能看到星号，两个出口口径一致。
      const maskedOrders = rowsOf(await listOrders(tokens.r10, `keyword=${encodeURIComponent(tag)}`));
      expect(maskedOrders[0]?.collectCost).toBe('***');
      expect(maskedOrders[0]?.partsCost).toBe('***');

      const adminDetail = await req('GET', `/api/v1/approvals/${approvalId}`, { token: adminToken });
      expect(adminDetail.status).toBe(200);
      const adminSnapshot = (adminDetail.json?.data as { payloadSnapshot: Record<string, unknown> }).payloadSnapshot;
      expect(adminSnapshot.collectCost).toBe('123.45');
      expect(adminSnapshot.partsCost).toBe('6.78');
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('驳回前审时收结残留入账实例并把 PENDING_POST 清为 WAIVED', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 驳回收结`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: true, repairCreditPost: true });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '27.00',
      });
      const row = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0];
      expect(row?.orderStatus).toBe('PRE_AUDIT_PENDING');
      const staleApprovalId = randomUUID();
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.repairWorkOrder.update({
          where: { id },
          data: { creditPostStatus: 'PENDING_POST', creditPostApprovalId: staleApprovalId, version: { increment: 1 } },
        });
        await tx.approvalInstance.create({
          data: {
            id: staleApprovalId,
            companyId: DEMO_IDS.companyAlpha,
            approvalNo: `SP-GDZ-REJ-${stamp}-${randomUUID().slice(0, 3).toUpperCase()}`,
            bizScene: 'REPAIR_CREDIT_POST',
            bizEntityType: 'RepairWorkOrder',
            bizEntityId: id,
            requiredAuthCode: 'approval:business:decide',
            storeId: DEMO_IDS.storePudong,
            applicantMemberId: DEMO_IDS.memberAlphaAdmin,
            auditStatus: 'PENDING',
            payloadSnapshot: {
              orderNo: row?.orderNo,
              billAmount: '27.00',
              direction: 'RECEIVABLE',
              creditPostApprovalId: staleApprovalId,
            },
          },
        });
      });

      const rejected = await req('POST', `/api/v1/approvals/${row?.preAuditApprovalId}/decision`, {
        token: adminToken,
        body: { decision: 'REJECT', version: row?.preAuditApprovalVersion },
      });
      expect(rejected.status).toBe(200);
      const after = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: {
            orderStatus: true,
            preAuditStatus: true,
            creditPostStatus: true,
            creditPostApprovalId: true,
            financeBillId: true,
          },
        }),
      );
      expect(after?.orderStatus).toBe('CANCELLED');
      expect(after?.preAuditStatus).toBe('REJECTED');
      expect(after?.creditPostStatus).toBe('WAIVED');
      expect(after?.creditPostApprovalId).toBeNull();
      expect(after?.financeBillId).toBeNull();
      const stale = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.approvalInstance.findUnique({ where: { id: staleApprovalId }, select: { auditStatus: true } }),
      );
      expect(stale?.auditStatus).toBe('CANCELLED');
      expect(await billsForOrder(row?.orderNo as string)).toHaveLength(0);
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('已入账工单带残留待批入账实例时也不能归档', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 已入账残留归档`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: false });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '29.00',
      });
      const posted = await req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
        token: adminToken,
        body: { version: 1 },
      });
      expect(posted.status).toBe(200);
      const row = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0];
      expect(row?.orderStatus).toBe('POSTED_TO_FINANCE');
      const staleApprovalId = randomUUID();
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.approvalInstance.create({
          data: {
            id: staleApprovalId,
            companyId: DEMO_IDS.companyAlpha,
            approvalNo: `SP-GDZ-ARC-${stamp}-${randomUUID().slice(0, 3).toUpperCase()}`,
            bizScene: 'REPAIR_CREDIT_POST',
            bizEntityType: 'RepairWorkOrder',
            bizEntityId: id,
            requiredAuthCode: 'approval:business:decide',
            storeId: DEMO_IDS.storePudong,
            applicantMemberId: DEMO_IDS.memberAlphaAdmin,
            auditStatus: 'PENDING',
            payloadSnapshot: { orderNo: row?.orderNo, billAmount: '29.00', direction: 'RECEIVABLE' },
          },
        });
      });

      const archived = await req('POST', `/api/v1/work-orders/${id}/transition`, {
        token: adminToken,
        body: { nextStatus: 'CLOSED_ARCHIVED', version: row?.version },
      });
      expect(archived.status).toBe(409);
      expect(archived.json?.error?.message).toContain('待入账审批期间不能归档');
      const after = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: { orderStatus: true, creditPostStatus: true, financeBillId: true },
        }),
      );
      expect(after?.orderStatus).toBe('POSTED_TO_FINANCE');
      expect(after?.creditPostStatus).toBe('POSTED');
      expect(after?.financeBillId).toBeTruthy();
      expect(await billsForOrder(row?.orderNo as string)).toHaveLength(1);
      const stale = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.approvalInstance.findUnique({ where: { id: staleApprovalId }, select: { auditStatus: true } }),
      );
      expect(stale?.auditStatus).toBe('PENDING');
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('显式传 assigneeMemberId: null 时解除指派不被原执行人调店阻断', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 解除指派`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: false });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '15.00',
        assigneeMemberId: memberIds.r11,
      });
      // 原执行人调店后，显式解除指派的合法请求不能再用旧人做校验。
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.companyMember.update({
          where: { id: memberIds.r11 },
          data: { storeId: DEMO_IDS.storeXuhui },
        });
      });
      const row = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0];
      expect(row?.assigneeName).toBeTruthy();
      const moved = await req('POST', `/api/v1/work-orders/${id}/transition`, {
        token: adminToken,
        body: { nextStatus: 'IN_PROGRESS', assigneeMemberId: null, version: row?.version },
      });
      expect(moved.status).toBe(200);
      const after = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: { orderStatus: true, assigneeMemberId: true },
        }),
      );
      expect(after?.orderStatus).toBe('IN_PROGRESS');
      expect(after?.assigneeMemberId).toBeNull();
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('无金额查看权时审批快照、入账申请和直接入账响应都遮蔽 billAmount', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} billAmount遮蔽`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: true });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '77.77',
        partsCost: '8.88',
      });
      const applied = await req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
        token: tokens.r12,
        body: { version: 1 },
      });
      expect(applied.status).toBe(200);
      const appliedBody = applied.json?.data as { approvalId: string; billAmount: string };
      expect(appliedBody.billAmount).toBe('***');

      const maskedList = await req('GET', '/api/v1/approvals?bizScene=REPAIR_CREDIT_POST&pageSize=100', {
        token: tokens.r10,
      });
      expect(maskedList.status).toBe(200);
      const maskedItem = (
        maskedList.json?.data as Array<{ id: string; payloadSnapshot: Record<string, unknown> }>
      ).find((item) => item.id === appliedBody.approvalId);
      expect(maskedItem?.payloadSnapshot.billAmount).toBe('***');
      expect(maskedItem?.payloadSnapshot.collectCost).toBe('***');
      expect(maskedItem?.payloadSnapshot.partsCost).toBe('***');

      const maskedDetail = await req('GET', `/api/v1/approvals/${appliedBody.approvalId}`, { token: tokens.r10 });
      expect(maskedDetail.status).toBe(200);
      const maskedSnapshot = (maskedDetail.json?.data as { payloadSnapshot: Record<string, unknown> })
        .payloadSnapshot;
      expect(maskedSnapshot.billAmount).toBe('***');

      const adminDetail = await req('GET', `/api/v1/approvals/${appliedBody.approvalId}`, { token: adminToken });
      expect(adminDetail.status).toBe(200);
      const adminSnapshot = (adminDetail.json?.data as { payloadSnapshot: Record<string, unknown> })
        .payloadSnapshot;
      expect(adminSnapshot.billAmount).toBe('77.77');

      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: false });
      const directTag = `${tag} 直接`;
      const directId = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: directTag,
        collectCost: '66.66',
        partsCost: '0.00',
      });
      const direct = await req('POST', `/api/v1/work-orders/${directId}/post-to-finance`, {
        token: tokens.r12,
        body: { version: 1 },
      });
      expect(direct.status).toBe(200);
      expect((direct.json?.data as { billAmount: string }).billAmount).toBe('***');
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('已有账单或已入账标志的历史工单同样锁定费用和责任方，不再只看业务状态', async () => {
    const tag = `${formTag} 账单锁定`;
    const id = await createOrder({
      roomId: moneyRoomId,
      storeId: DEMO_IDS.storePudong,
      description: tag,
      collectCost: '40.00',
      partsCost: '5.00',
    });
    const completed = await req('POST', `/api/v1/work-orders/${id}/transition`, {
      token: adminToken,
      body: { nextStatus: 'COMPLETED_WAIT_CONFIRM', version: 1 },
    });
    expect(completed.status).toBe(200);
    const completedVersion = (completed.json?.data as { version: number }).version;

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.repairWorkOrder.update({
        where: { id },
        data: { financeBillId: randomUUID() },
      });
    });
    const cancel = () => req('POST', `/api/v1/work-orders/${id}/transition`, {
      token: adminToken, body: { nextStatus: 'CANCELLED', version: completedVersion },
    });
    expect((await cancel()).status).toBe(409);
    const patched = await req('PATCH', `/api/v1/work-orders/${id}`, {
      token: adminToken,
      body: { collectCost: '41.00', version: completedVersion },
    });
    expect(patched.status).toBe(409);
    const archived = await req('POST', `/api/v1/work-orders/${id}/transition`, {
      token: adminToken,
      body: { nextStatus: 'CLOSED_ARCHIVED', collectCost: '41.00', version: completedVersion },
    });
    expect(archived.status).toBe(409);
    expect(archived.json?.error?.message).toContain('已入账工单归档不可修改');
    const afterBillOnly = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.repairWorkOrder.findUnique({
        where: { id },
        select: { orderStatus: true, collectCost: true, financeBillId: true },
      }),
    );
    expect(afterBillOnly?.orderStatus).toBe('COMPLETED_WAIT_CONFIRM');
    expect(String(afterBillOnly?.collectCost)).toBe('40');
    expect(afterBillOnly?.financeBillId).toBeTruthy();

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.repairWorkOrder.update({
        where: { id },
        data: { financeBillId: null, creditPostStatus: 'POSTED' },
      });
    });
    const patchedPosted = await req('PATCH', `/api/v1/work-orders/${id}`, {
      token: adminToken,
      body: { partsCost: '6.00', version: completedVersion },
    });
    expect(patchedPosted.status).toBe(409);
    expect((await cancel()).status).toBe(409);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.repairWorkOrder.update({
        where: { id },
        data: { creditPostStatus: 'UNPOSTED', orderStatus: 'POSTED_TO_FINANCE' },
      });
    });
    const removed = await req('POST', '/api/v1/work-orders/batch-delete', {
      token: adminToken, body: { orderIds: [id] },
    });
    expect(removed.json?.data).toMatchObject({ deletedCount: 0, skippedPostedCount: 1 });
  });

  it('创建与换房按写入当时的房间门店落库，房间已转店后不会挂回旧店', async () => {
    const target = await createHousing(DEMO_IDS.storePudong, `测试-勿用 转店目标${stamp}`);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.housing.update({ where: { id: target.housingId }, data: { storeId: DEMO_IDS.storeXuhui } });
      await tx.room.update({ where: { id: target.roomId }, data: { storeId: DEMO_IDS.storeXuhui } });
    });
    const created = await req('POST', '/api/v1/work-orders', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storeXuhui,
        roomId: target.roomId,
        kind: 'REPAIR',
        source: 'PC',
        description: `测试-勿用 转店后创建${stamp}`,
        directEnterRepair: false,
        responsibility: 'TENANT',
        collectCost: '1.00',
        partsCost: '0.00',
      },
    });
    expect(created.status).toBe(201);
    const createdId = (created.json?.data as { id: string }).id;
    orderIds.push(createdId);
    const createdStore = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.repairWorkOrder.findUnique({ where: { id: createdId }, select: { storeId: true, roomId: true } }),
    );
    expect(createdStore?.storeId).toBe(DEMO_IDS.storeXuhui);
    expect(createdStore?.roomId).toBe(target.roomId);

    const mismatch = await req('POST', '/api/v1/work-orders', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        roomId: target.roomId,
        kind: 'REPAIR',
        source: 'PC',
        description: `测试-勿用 转店后旧店请求${stamp}`,
        directEnterRepair: false,
        responsibility: 'TENANT',
        collectCost: '1.00',
        partsCost: '0.00',
      },
    });
    expect(mismatch.status).toBe(404);

    const movableId = await createOrder({
      roomId: moneyRoomId,
      storeId: DEMO_IDS.storePudong,
      description: `测试-勿用 换房到转店房间${stamp}`,
      collectCost: '2.00',
    });
    const row = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(`换房到转店房间${stamp}`)}`))[0];
    const moved = await req('PATCH', `/api/v1/work-orders/${movableId}`, {
      token: adminToken,
      body: { roomId: target.roomId, version: row?.version },
    });
    expect(moved.status).toBe(200);
    const movedStore = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.repairWorkOrder.findUnique({ where: { id: movableId }, select: { storeId: true, roomId: true } }),
    );
    expect(movedStore?.storeId).toBe(DEMO_IDS.storeXuhui);
    expect(movedStore?.roomId).toBe(target.roomId);
  });

  it('转店后的待前审工单不在新店泄露旧实例，并可在新店重新发起前审', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 转店重发前审`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: true, repairCreditPost: false });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '18.00',
      });
      const oldRow = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0];
      const oldApprovalId = oldRow?.preAuditApprovalId as string;
      expect(oldApprovalId).toBeTruthy();
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.repairWorkOrder.update({
          where: { id },
          data: { storeId: DEMO_IDS.storeXuhui, version: { increment: 1 } },
        });
      });

      const xuhuiList = await listOrders(tokens.r8, `keyword=${encodeURIComponent(tag)}`);
      expect(xuhuiList.status).toBe(200);
      const xuhuiRow = rowsOf(xuhuiList)[0];
      expect(xuhuiRow?.storeId).toBe(DEMO_IDS.storeXuhui);
      expect(xuhuiRow?.preAuditApprovalId).toBeNull();
      expect(xuhuiRow?.preAuditApprovalVersion).toBeNull();
      expect(xuhuiRow?.preAuditReissueRequired).toBe(true);
      const beforeSummary = await summaryOf(tokens.r8, `keyword=${encodeURIComponent(tag)}`);
      expect(beforeSummary.auditStats.preAuditPending).toBe(0);

      await switchScope(adminToken, { mode: 'STORE', storeId: DEMO_IDS.storeXuhui });
      const detail = await req('GET', `/api/v1/approvals/${oldApprovalId}`, { token: adminToken });
      expect(detail.status).toBe(404);
      const queue = await req('GET', '/api/v1/approvals?bizScene=REPAIR_PRE_AUDIT&auditStatus=PENDING', { token: adminToken });
      expect(queue.status).toBe(200);
      expect(queue.json?.data).not.toContainEqual(expect.objectContaining({ id: oldApprovalId }));
      const countsBefore = await req('GET', '/api/v1/approvals/scene-counts', { token: adminToken });
      expect(countsBefore.status).toBe(200);
      const storePending = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.approvalInstance.count({
        where: { storeId: DEMO_IDS.storeXuhui, bizScene: 'REPAIR_PRE_AUDIT', auditStatus: { in: ['PENDING', 'IN_REVIEW'] } },
      }));
      expect((countsBefore.json?.data as Record<string, number>).REPAIR_PRE_AUDIT ?? 0).toBe(storePending);
      const attempts = await Promise.all([1, 2].map(() =>
        req('POST', `/api/v1/work-orders/${id}/reissue-pre-audit`, { token: tokens.r8 }),
      ));
      expect(attempts.map((result) => result.status).sort()).toEqual([200, 409]);
      const reissued = attempts.find((result) => result.status === 200)!;
      expect(reissued.status).toBe(200);
      const newApprovalId = (reissued.json?.data as { approvalId: string }).approvalId;
      expect(newApprovalId).toBeTruthy();
      expect(newApprovalId).not.toBe(oldApprovalId);
      const afterList = rowsOf(await listOrders(tokens.r8, `keyword=${encodeURIComponent(tag)}`))[0];
      expect(afterList?.preAuditApprovalId).toBe(newApprovalId);
      expect(afterList?.preAuditReissueRequired).toBe(false);
      const afterSummary = await summaryOf(tokens.r8, `keyword=${encodeURIComponent(tag)}`);
      expect(afterSummary.auditStats.preAuditPending).toBe(1);

      const oldApproval = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.approvalInstance.findUnique({ where: { id: oldApprovalId }, select: { auditStatus: true } }),
      );
      expect(oldApproval?.auditStatus).toBe('CANCELLED');
      const approved = await req('POST', `/api/v1/approvals/${newApprovalId}/decision`, {
        token: adminToken,
        body: { decision: 'APPROVE', version: 1 },
      });
      expect(approved.status).toBe(200);
      const afterApprove = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: { orderStatus: true, preAuditStatus: true, storeId: true },
        }),
      );
      expect(afterApprove?.orderStatus).toBe('SUBMITTED');
      expect(afterApprove?.preAuditStatus).toBe('APPROVED');
      expect(afterApprove?.storeId).toBe(DEMO_IDS.storeXuhui);
    } finally {
      await switchScope(adminToken, { mode: 'COMPANY' });
      await putAuditGatePayload(originalGate);
    }
  });

  it('规则按工单房间业务类型和门店解析：公司关闭、门店开启生效，限定整租不误用于合租', async () => {
    const originalGate = await readAuditGatePayload();
    let previousStoreRule: { businessType: string | null; rulePayload: unknown } | null = null;
    try {
      previousStoreRule = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        const existing = await tx.businessRuleConfig.findFirst({
          where: {
            companyId: DEMO_IDS.companyAlpha,
            scopeType: 'STORE',
            scopeId: DEMO_IDS.storePudong,
            ruleDomain: 'AUDIT_GATE',
            ruleKey: 'contract_gates',
          },
          select: { businessType: true, rulePayload: true },
        });
        return existing ? { businessType: existing.businessType, rulePayload: existing.rulePayload } : null;
      });
      const joint = await createHousing(DEMO_IDS.storePudong, `测试-勿用 合租${stamp}`, 'JOINT');
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: false });
      await putScopedAuditGatePayload({
        scopeType: 'STORE',
        scopeId: DEMO_IDS.storePudong,
        payload: { repairPreAudit: true, repairCreditPost: false },
        businessType: 'WHOLE',
      });

      const effective = await req('GET', `/api/v1/rules/effective?ruleDomain=AUDIT_GATE&roomId=${moneyRoomId}`, { token: adminToken });
      expect(effective.status).toBe(200);
      expect(effective.json?.data).toContainEqual(expect.objectContaining({
        ruleKey: 'contract_gates',
        effectiveValue: expect.objectContaining({ repairPreAudit: true, repairCreditPost: false }),
        keySources: expect.objectContaining({ repairPreAudit: 'STORE' }),
      }));
      const wholeTag = `${formTag} 规则整租${stamp}`;
      await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: wholeTag,
        collectCost: '1.00',
      });
      const wholeRow = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(wholeTag)}`))[0];
      expect(wholeRow?.orderStatus).toBe('PRE_AUDIT_PENDING');

      const jointTag = `${formTag} 规则合租${stamp}`;
      await createOrder({
        roomId: joint.roomId,
        storeId: DEMO_IDS.storePudong,
        description: jointTag,
        collectCost: '1.00',
      });
      const jointRow = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(jointTag)}`))[0];
      expect(jointRow?.orderStatus).toBe('SUBMITTED');
      expect(jointRow?.preAuditStatus).toBe('NOT_REQUIRED');

      await putScopedAuditGatePayload({
        scopeType: 'STORE',
        scopeId: DEMO_IDS.storePudong,
        payload: { repairPreAudit: false, repairCreditPost: true },
        businessType: null,
      });
      const creditId = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: `${formTag} 门店入账审核${stamp}`,
        collectCost: '33.00',
      });
      const applied = await req('POST', `/api/v1/work-orders/${creditId}/post-to-finance`, {
        token: adminToken,
        body: { version: 1 },
      });
      expect(applied.status).toBe(200);
      expect((applied.json?.data as { pendingApproval?: boolean }).pendingApproval).toBe(true);
    } finally {
      await putAuditGatePayload(originalGate);
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        if (previousStoreRule) {
          await tx.businessRuleConfig.updateMany({
            where: {
              companyId: DEMO_IDS.companyAlpha,
              scopeType: 'STORE',
              scopeId: DEMO_IDS.storePudong,
              ruleDomain: 'AUDIT_GATE',
              ruleKey: 'contract_gates',
            },
            data: {
              businessType: previousStoreRule.businessType as 'WHOLE' | 'JOINT' | 'CENTRALIZED' | null,
              rulePayload: previousStoreRule.rulePayload as Prisma.InputJsonValue,
            },
          });
        } else {
          await tx.businessRuleConfig.deleteMany({
            where: {
              companyId: DEMO_IDS.companyAlpha,
              scopeType: 'STORE',
              scopeId: DEMO_IDS.storePudong,
              ruleDomain: 'AUDIT_GATE',
              ruleKey: 'contract_gates',
            },
          });
        }
      });
    }
  });

  it('审批入账按申请快照的交易日期与费用科目出账，不随批准日期漂移', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 快照账期`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: true });
      const subject = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.feeSubject.findFirst({
          where: { companyId: DEMO_IDS.companyAlpha, groupCode: '121' },
          select: { id: true },
        }),
      );
      expect(subject?.id).toBeTruthy();
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '55.00',
      });
      const applied = await req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
        token: adminToken,
        body: { version: 1, tradeDate: '2026-10-31', feeSubjectId: subject?.id },
      });
      expect(applied.status).toBe(200);
      const approvalId = (applied.json?.data as { approvalId: string }).approvalId;
      const detail = await req('GET', `/api/v1/approvals/${approvalId}`, { token: adminToken });
      const snapshot = (detail.json?.data as { payloadSnapshot: Record<string, unknown> }).payloadSnapshot;
      expect(snapshot.tradeDate).toBe('2026-10-31');
      expect(snapshot.feeSubjectId).toBe(subject?.id);

      const approved = await req('POST', `/api/v1/approvals/${approvalId}/decision`, {
        token: adminToken,
        body: { decision: 'APPROVE', version: 1 },
      });
      expect(approved.status).toBe(200);
      const orderNo = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0]?.orderNo as string;
      const bill = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.financeBill.findFirst({
          where: { billTerm: { contains: orderNo }, deletedAt: null },
          include: { items: { select: { feeSubjectId: true, itemTradeDate: true } } },
        }),
      );
      expect(bill).toBeTruthy();
      expect(bill?.tradeDate.toISOString().slice(0, 10)).toBe('2026-10-31');
      expect(bill?.items[0]?.itemTradeDate.toISOString().slice(0, 10)).toBe('2026-10-31');
      expect(bill?.items[0]?.feeSubjectId).toBe(subject?.id);
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('待入账期间改门牌号会收结失效申请，原工单可按当前资料重新申请并按新地址出账', async () => {
    const originalGate = await readAuditGatePayload();
    const housing = await createHousing(DEMO_IDS.storePudong, `测试-勿用 门牌${stamp}`);
    const newDoor = `测试-勿用 门牌改${stamp}`;
    const tag = `${formTag} 门牌重提${stamp}`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: true });
      const id = await createOrder({
        roomId: housing.roomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '21.00',
      });
      const applied = await req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
        token: adminToken,
        body: { version: 1 },
      });
      expect(applied.status).toBe(200);
      const oldApprovalId = (applied.json?.data as { approvalId: string }).approvalId;

      // 模拟历史实例的快照恰好等于改回后的门牌，但当前工单绑定的是另一笔申请。
      const currentAddress = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        const room = await tx.room.findUniqueOrThrow({
          where: { id: housing.roomId },
          include: { housing: { include: { community: true } } },
        });
        return `${room.housing.community.communityName} ${newDoor} ${room.roomNumber}`;
      });
      const historical = await createHistoricalCreditPostApproval(oldApprovalId, currentAddress);
      const housingVersion = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.housing.findUnique({ where: { id: housing.housingId }, select: { version: true } }),
      );
      const changed = await req('PATCH', `/api/v1/housings/${housing.housingId}`, {
        token: adminToken,
        body: { mode: 'UPDATE', version: housingVersion?.version, doorNumber: newDoor },
      });
      expect(changed.status).toBe(200);
      const oldApproval = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.approvalInstance.findUnique({ where: { id: oldApprovalId }, select: { auditStatus: true } }),
      );
      expect(oldApproval?.auditStatus).toBe('CANCELLED');
      const afterChange = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id },
          select: { orderStatus: true, creditPostStatus: true, creditPostApprovalId: true, version: true },
        }),
      );
      expect(afterChange?.orderStatus).toBe('SUBMITTED');
      expect(afterChange?.creditPostStatus).toBe('WAIVED');
      expect(afterChange?.creditPostApprovalId).toBeNull();
      const historicalAfter = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.approvalInstance.findUniqueOrThrow({ where: { id: historical.id }, select: { auditStatus: true } }),
      );
      expect(historicalAfter.auditStatus).toBe('CANCELLED');

      const reapplied = await req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
        token: adminToken,
        body: { version: afterChange?.version },
      });
      expect(reapplied.status).toBe(200);
      const newApprovalId = (reapplied.json?.data as { approvalId: string }).approvalId;
      expect(newApprovalId).not.toBe(oldApprovalId);
      const summary = await summaryOf(adminToken, `keyword=${encodeURIComponent(tag)}`);
      expect(summary.auditStats.pendingPost).toBe(1);

      const approved = await req('POST', `/api/v1/approvals/${newApprovalId}/decision`, {
        token: adminToken,
        body: { decision: 'APPROVE', version: 1 },
      });
      expect(approved.status).toBe(200);
      const orderNo = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0]?.orderNo as string;
      const bill = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.financeBill.findFirst({
          where: { billTerm: { contains: orderNo }, deletedAt: null },
          select: { propertyAddressSnapshot: true },
        }),
      );
      expect(bill?.propertyAddressSnapshot).toContain(newDoor);
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('编辑前审类型或描述会收结旧实例，绕过编辑直接改库也无法按旧快照批准', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 前审编辑失效`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: true, repairCreditPost: false });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: `${tag} 原描述`,
        collectCost: '19.00',
      });
      const row = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0];
      const oldApprovalId = row?.preAuditApprovalId as string;
      const edited = await req('PATCH', `/api/v1/work-orders/${id}`, {
        token: adminToken,
        body: { description: `${tag} 新描述`, version: row?.version },
      });
      expect(edited.status).toBe(200);
      const cancelled = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.approvalInstance.findUnique({ where: { id: oldApprovalId }, select: { auditStatus: true } }),
      );
      expect(cancelled?.auditStatus).toBe('CANCELLED');
      const afterEdit = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0];
      expect(afterEdit?.preAuditApprovalId).toBeNull();
      expect(afterEdit?.preAuditReissueRequired).toBe(true);
      expect(afterEdit?.orderStatus).toBe('PRE_AUDIT_PENDING');

      const reissued = await req('POST', `/api/v1/work-orders/${id}/reissue-pre-audit`, {
        token: adminToken,
      });
      expect(reissued.status).toBe(200);
      const newApprovalId = (reissued.json?.data as { approvalId: string }).approvalId;
      const approved = await req('POST', `/api/v1/approvals/${newApprovalId}/decision`, {
        token: adminToken,
        body: { decision: 'APPROVE', version: 1 },
      });
      expect(approved.status).toBe(200);

      const bypassTag = `${tag} 直接改库`.padEnd(125, '长');
      const bypassId = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: `${bypassTag} 原描述`,
        collectCost: '20.00',
      });
      const bypassRow = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(bypassTag)}`))[0];
      const bypassApprovalId = bypassRow?.preAuditApprovalId as string;
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.repairWorkOrder.update({
          where: { id: bypassId },
          data: { description: `${bypassTag} 被改写` },
        });
      });
      const staleApprove = await req('POST', `/api/v1/approvals/${bypassApprovalId}/decision`, {
        token: adminToken,
        body: { decision: 'APPROVE', version: bypassRow?.preAuditApprovalVersion },
      });
      expect(staleApprove.status).toBe(409);
      expect(staleApprove.json?.error?.message).toContain('工单类型或描述已修改');
      const bypassAfter = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.repairWorkOrder.findUnique({
          where: { id: bypassId },
          select: { orderStatus: true, preAuditStatus: true },
        }),
      );
      expect(bypassAfter?.orderStatus).toBe('PRE_AUDIT_PENDING');
      expect(bypassAfter?.preAuditStatus).toBe('PENDING');
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('无金额查看权时待批编辑携带金额字段，成功/冲突响应与真实金额无关', async () => {
    const originalGate = await readAuditGatePayload();
    const tag = `${formTag} 待批金额不泄露`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: true });
      const id = await createOrder({
        roomId: moneyRoomId,
        storeId: DEMO_IDS.storePudong,
        description: tag,
        collectCost: '123.45',
      });
      const applied = await req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
        token: adminToken,
        body: { version: 1 },
      });
      expect(applied.status).toBe(200);
      const row = rowsOf(await listOrders(tokens.r6, `keyword=${encodeURIComponent(tag)}`))[0];
      expect(row?.collectCost).toBe('***');
      const equal = await req('PATCH', `/api/v1/work-orders/${id}`, {
        token: tokens.r6,
        body: { collectCost: '123.45', version: row?.version },
      });
      const different = await req('PATCH', `/api/v1/work-orders/${id}`, {
        token: tokens.r6,
        body: { collectCost: '999.00', version: row?.version },
      });
      expect(equal.status).toBe(409);
      expect(different.status).toBe(409);
      expect(equal.json?.error?.message).toBe(different.json?.error?.message);

      const completeEqual = await req('POST', `/api/v1/work-orders/${id}/transition`, {
        token: tokens.r6,
        body: { nextStatus: 'COMPLETED_WAIT_CONFIRM', collectCost: '123.45', version: row?.version },
      });
      const completeDifferent = await req('POST', `/api/v1/work-orders/${id}/transition`, {
        token: tokens.r6,
        body: { nextStatus: 'COMPLETED_WAIT_CONFIRM', collectCost: '999.00', version: row?.version },
      });
      expect(completeEqual.status).toBe(409);
      expect(completeDifferent.status).toBe(409);
      expect(completeEqual.json?.error?.message).toBe(completeDifferent.json?.error?.message);

      const textOnly = await req('PATCH', `/api/v1/work-orders/${id}`, {
        token: tokens.r6,
        body: { description: `${tag} 仅改描述`, version: row?.version },
      });
      expect(textOnly.status).toBe(200);
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('离职交接会带走存量工单，且人员校验与交接共用行锁', async () => {
    const tag = `${formTag} 离职交接`;
    const id = await createOrder({
      roomId: moneyRoomId,
      storeId: DEMO_IDS.storePudong,
      description: tag,
      collectCost: '3.00',
      assigneeMemberId: memberIds.r13,
      butlerMemberId: memberIds.r13,
    });
    const wrongStore = await req('POST', `/api/v1/org/members/${memberIds.r13}/resign-transfer`, {
      token: adminToken,
      body: { successorMemberId: memberIds.r8, leaveDate: '2026-11-30' },
    });
    expect(wrongStore.status).toBe(409);
    const handedOver = await req('POST', `/api/v1/org/members/${memberIds.r13}/resign-transfer`, {
      token: adminToken,
      body: { successorMemberId: memberIds.r14, leaveDate: '2026-11-30', leaveReason: '测试-勿用 交接' },
    });
    expect(handedOver.status).toBe(200);
    const after = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.repairWorkOrder.findUnique({
        where: { id },
        select: { assigneeMemberId: true, butlerMemberId: true },
      }),
    );
    expect(after?.assigneeMemberId).toBe(memberIds.r14);
    expect(after?.butlerMemberId).toBe(memberIds.r14);
    const resigned = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.companyMember.findUnique({ where: { id: memberIds.r13 }, select: { employmentStatus: true } }),
    );
    expect(resigned?.employmentStatus).toBe('RESIGNED');
    // 已离职人员不能再被新工单或新派单写入。
    const rejected = await req('POST', '/api/v1/work-orders', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        roomId: moneyRoomId,
        kind: 'REPAIR',
        source: 'PC',
        description: `${tag} 离职后新增`,
        directEnterRepair: false,
        responsibility: 'TENANT',
        collectCost: '0.00',
        partsCost: '0.00',
        assigneeMemberId: memberIds.r13,
      },
    });
    expect(rejected.status).toBe(404);
    expect(rejected.json?.error?.message).toContain('已调店或已停用');
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.update({
        where: { id: memberIds.r13 },
        data: { employmentStatus: 'ACTIVE' },
      });
    });
  });

  it('出账拒绝不能确认的科目与日期，业主承担的收付款人在两条入账路径一致', async () => {
    const gate = await readAuditGatePayload();
    const subject = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.feeSubject.findFirstOrThrow({
      where: { groupCode: '121', subjectCode: 'repair_charge' },
    }));
    try {
      for (const approvalRequired of [false, true]) {
        await putAuditGatePayload({ ...gate, repairPreAudit: false, repairCreditPost: approvalRequired });
        const id = await createOrder({ roomId: moneyRoomId, storeId: DEMO_IDS.storePudong,
          responsibility: 'LANDLORD', description: `${formTag} 业主承担${approvalRequired}`, collectCost: '18.00' });
        const submit = (fields: Record<string, unknown>) => req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
          token: adminToken, body: { version: 1, ...fields },
        });
        expect((await submit({ feeSubjectId: randomUUID() })).status).toBe(400);
        expect((await submit({})).status).toBe(400);
        expect((await submit({ feeSubjectId: subject.id, tradeDate: '2026-02-31' })).status).toBe(400);
        const applied = await submit({ feeSubjectId: subject.id, tradeDate: '2024-02-29' });
        expect(applied.status).toBe(200);
        if (approvalRequired) {
          const approvalId = (applied.json?.data as { approvalId: string }).approvalId;
          const saved = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
            tx.approvalInstance.findUniqueOrThrow({ where: { id: approvalId } }));
          const snapshot = saved.payloadSnapshot as Prisma.JsonObject;
          const decide = () => req('POST', `/api/v1/approvals/${approvalId}/decision`, {
            token: adminToken, body: { decision: 'APPROVE', version: 1 },
          });
          for (const incomplete of [{ ...snapshot, tradeDate: null }, { ...snapshot, feeSubjectId: null }]) {
            await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.approvalInstance.update({
              where: { id: approvalId }, data: { payloadSnapshot: incomplete },
            }));
            expect((await decide()).status).toBe(400);
            expect(await billsForOrder(String(snapshot.orderNo))).toHaveLength(0);
          }
          await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.approvalInstance.update({
            where: { id: approvalId }, data: { payloadSnapshot: snapshot },
          }));
          expect((await decide()).status).toBe(200);
        }
        const bill = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
          const order = await tx.repairWorkOrder.findUniqueOrThrow({ where: { id } });
          return tx.financeBill.findUniqueOrThrow({ where: { id: order.financeBillId! }, include: { items: true } });
        });
        expect([bill.counterpartyType, bill.counterpartyName]).toEqual(['LANDLORD', '业主维修承担方']);
        expect(bill.tradeDate.toISOString().slice(0, 10)).toBe('2024-02-29');
        expect(bill.items[0].feeSubjectId).toBe(subject.id);
      }
    } finally {
      await putAuditGatePayload(gate);
    }
  });

  it('转店与出账共用房间锁，旧店失效的待批实例可以在新店重提', async () => {
    const gate = await readAuditGatePayload();
    const prefix = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.storeFront.findUniqueOrThrow({ where: { id: DEMO_IDS.storeXuhui }, select: { houseCodePrefix: true } }));
    try {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.storeFront.update({
        where: { id: DEMO_IDS.storeXuhui }, data: { houseCodePrefix: 'XH' },
      }));
      for (const approvalRequired of [false, true]) {
        await putAuditGatePayload({ ...gate, repairPreAudit: false, repairCreditPost: approvalRequired });
        const housing = await createHousing(DEMO_IDS.storePudong, `测试-勿用 转店竞态${approvalRequired}${stamp}`);
        const id = await createOrder({ roomId: housing.roomId, storeId: DEMO_IDS.storePudong,
          description: `${formTag} 转店竞态`, collectCost: '16.00' });
        const submit = (token: string, version: number) => req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
          token, body: { version },
        });
        let approvalId: string | undefined;
        if (approvalRequired) {
          const request = await submit(tokens.r3, 1);
          expect(request.status).toBe(200);
          approvalId = (request.json?.data as { approvalId: string }).approvalId;
        }
        const [posted, moved] = await Promise.all([
          approvalId ? req('POST', `/api/v1/approvals/${approvalId}/decision`, {
            token: tokens.r10, body: { decision: 'APPROVE', version: 1 },
          }) : submit(tokens.r3, 1),
          req('POST', '/api/v1/housings/transfer-store', { token: adminToken, body: {
            transferType: 1, businessType: 'WHOLE', beforeStoreId: DEMO_IDS.storePudong,
            afterStoreId: DEMO_IDS.storeXuhui, housingIds: [housing.housingId],
          } }),
        ]);
        expect(moved.status).toBe(200);
        expect([200, 404, 409]).toContain(posted.status);
        const order = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
          tx.repairWorkOrder.findUniqueOrThrow({ where: { id } }));
        expect(order.storeId).toBe(DEMO_IDS.storeXuhui);
        const bills = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
          tx.financeBill.findMany({ where: { roomId: housing.roomId, sourceType: 'WORK_ORDER' } }));
        expect(bills.map((bill) => [bill.id, bill.storeId])).toEqual(posted.status === 200 ? [[order.financeBillId, order.storeId]] : []);
        expect(order.creditPostStatus).not.toBe('PENDING_POST');
        expect((await submit(tokens.r3, order.version)).status).toBe(404);
      }

      // 模拟升级前遗留：地址未变、快照没有门店，旧店实例依然绑定当前工单。
      const id = await createOrder({ storeId: DEMO_IDS.storeXuhui, roomId: xuhuiRoomId,
        description: `${formTag} 旧实例门店`, collectCost: '16.00' });
      const submit = (version: number) => req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
        token: adminToken, body: { version },
      });
      const applied = await submit(1);
      expect(applied.status).toBe(200);
      const oldId = (applied.json?.data as { approvalId: string }).approvalId;
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        const approval = await tx.approvalInstance.findUniqueOrThrow({ where: { id: oldId } });
        const snapshot = { ...(approval.payloadSnapshot as Prisma.JsonObject) };
        delete snapshot.storeId;
        await tx.approvalInstance.update({
          where: { id: oldId }, data: { storeId: DEMO_IDS.storePudong, payloadSnapshot: snapshot },
        });
      });
      await switchScope(adminToken, { mode: 'STORE', storeId: DEMO_IDS.storeXuhui });
      const reissued = await submit(2);
      expect(reissued.status).toBe(200);
      expect((reissued.json?.data as { approvalId: string }).approvalId).not.toBe(oldId);
      const old = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.approvalInstance.findUniqueOrThrow({ where: { id: oldId } }));
      expect(old.auditStatus).toBe('CANCELLED');
    } finally {
      await switchScope(adminToken, { mode: 'COMPANY' });
      await putAuditGatePayload(gate);
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.storeFront.update({
        where: { id: DEMO_IDS.storeXuhui }, data: prefix,
      }));
    }
  });

  it('转店保留的旧店历史单与导出不读取当前门牌及租客', async () => {
    const housing = await createHousing(DEMO_IDS.storePudong, `测试-勿用 原门牌${stamp}`);
    const description = `${formTag} 历史维修`;
    const id = await createOrder({ roomId: housing.roomId, storeId: DEMO_IDS.storePudong, description, collectCost: '1.00' });
    const newDoor = `测试-勿用 换店后门牌${stamp}`;
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.repairWorkOrder.update({ where: { id }, data: { orderStatus: 'CLOSED_ARCHIVED' } });
      await tx.housing.update({ where: { id: housing.housingId }, data: { storeId: DEMO_IDS.storeXuhui, doorNumber: newDoor } });
      await tx.room.update({ where: { id: housing.roomId }, data: { storeId: DEMO_IDS.storeXuhui } });
    });
    await createContract(housing.housingId, housing.roomId);
    await switchScope(adminToken, { mode: 'STORE', storeId: DEMO_IDS.storePudong });
    try {
      const query = `kind=REPAIR&keyword=${encodeURIComponent(description)}`;
      const row = rowsOf(await listOrders(adminToken, query)).find((item) => item.id === id);
      expect(row).toMatchObject({ id, customerPhone: null, customerName: null, doorNumber: null, roomLabel: null });
      const byNewDoor = await listOrders(adminToken, `doorNumber=${encodeURIComponent(newDoor)}`);
      expect(rowsOf(byNewDoor)).toHaveLength(0);
      const exported = await reqBinary(`/api/v1/work-orders/export?${query}`, adminToken);
      expect(exported.status).toBe(200);
      const sheet = XLSX.utils.sheet_to_csv(XLSX.read(exported.buffer, { type: 'buffer' }).Sheets['第1页']);
      expect(sheet).toContain(description);
      expect(sheet).not.toContain(newDoor);
      expect(sheet).not.toContain('13800000000');
    } finally {
      await switchScope(adminToken, { mode: 'COMPANY' });
    }
  });

  it('转店保留的旧店已归档/已取消历史单不带出新店当前租客，新店当前工单与导出仍可见', async () => {
    const gatePrefix = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.storeFront.findUniqueOrThrow({ where: { id: DEMO_IDS.storeXuhui }, select: { houseCodePrefix: true } }));
    const housing = await createHousing(DEMO_IDS.storePudong, `测试-勿用 终态原门牌${stamp}`);
    const archivedDescription = `${formTag} 终态归档维修`;
    const cancelledDescription = `${formTag} 终态取消维修`;
    const cleaningDescription = `${formTag} 终态取消保洁`;
    const currentDescription = `${formTag} 新店当前维修`;
    const archivedId = await createOrder({
      roomId: housing.roomId, storeId: DEMO_IDS.storePudong, description: archivedDescription, collectCost: '1.00',
    });
    const cancelledId = await createOrder({
      roomId: housing.roomId, storeId: DEMO_IDS.storePudong, description: cancelledDescription, collectCost: '1.00',
    });
    const cleaningId = await createOrder({
      roomId: housing.roomId, storeId: DEMO_IDS.storePudong, kind: 'CLEANING',
      description: cleaningDescription, collectCost: '1.00',
    });
    const currentId = await createOrder({
      roomId: housing.roomId, storeId: DEMO_IDS.storePudong, description: currentDescription, collectCost: '2.00',
    });
    const newDoor = `测试-勿用 转店后门牌${stamp}`;
    const tenantName = '测试-勿用 张三';
    const plainPhone = '13800000000';
    const maskedPhone = maskPhone(plainPhone);
    const maskedName = maskPersonName(tenantName);
    try {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.storeFront.update({
          where: { id: DEMO_IDS.storeXuhui }, data: { houseCodePrefix: 'XH' },
        });
        await tx.repairWorkOrder.update({ where: { id: archivedId }, data: { orderStatus: 'CLOSED_ARCHIVED' } });
        await tx.repairWorkOrder.update({ where: { id: cancelledId }, data: { orderStatus: 'CANCELLED' } });
        await tx.repairWorkOrder.update({ where: { id: cleaningId }, data: { orderStatus: 'CANCELLED' } });
      });
      const transferred = await req('POST', '/api/v1/housings/transfer-store', {
        token: adminToken,
        body: {
          transferType: 1,
          businessType: 'WHOLE',
          beforeStoreId: DEMO_IDS.storePudong,
          afterStoreId: DEMO_IDS.storeXuhui,
          housingIds: [housing.housingId],
        },
      });
      expect(transferred.status).toBe(200);
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.housing.update({ where: { id: housing.housingId }, data: { doorNumber: newDoor } });
        const moved = await tx.repairWorkOrder.findUniqueOrThrow({ where: { id: currentId } });
        expect(moved.storeId).toBe(DEMO_IDS.storeXuhui);
        const kept = await tx.repairWorkOrder.findMany({
          where: { id: { in: [archivedId, cancelledId, cleaningId] } }, select: { id: true, storeId: true },
        });
        expect(kept.map((row) => [row.id, row.storeId]).sort()).toEqual(
          [
            [archivedId, DEMO_IDS.storePudong],
            [cancelledId, DEMO_IDS.storePudong],
            [cleaningId, DEMO_IDS.storePudong],
          ].sort(),
        );
      });
      await createContract(housing.housingId, housing.roomId);

      // 旧店范围：终态历史单仍留在旧店，列表不读取迁移后房间的当前租客与门牌。
      await switchScope(adminToken, { mode: 'STORE', storeId: DEMO_IDS.storePudong });
      const terminalQuery = `keyword=${encodeURIComponent(`${formTag} 终态`)}`;
      const expectedTerminalIds = [archivedId, cancelledId, cleaningId].sort();
      for (const token of [adminToken, tokens.r6]) {
        const terminalRows = rowsOf(await listOrders(token, terminalQuery));
        expect(terminalRows.map((row) => row.id).sort()).toEqual(expectedTerminalIds);
        for (const row of terminalRows) {
          expect(row).toMatchObject({
            id: row.id,
            storeId: DEMO_IDS.storePudong,
            customerPhone: null,
            customerName: null,
            doorNumber: null,
            roomLabel: null,
          });
        }
      }
      expect(rowsOf(await listOrders(adminToken, `doorNumber=${encodeURIComponent(newDoor)}`))).toHaveLength(0);
      expect(rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(currentDescription)}`))).toHaveLength(0);

      // 旧店维修/保洁导出：含终态历史单，但不得带出新店当前租客姓名、电话（明文或掩码）与新门牌。
      const repairExportQuery = `kind=REPAIR&keyword=${encodeURIComponent(`${formTag} 终态`)}`;
      const cleaningExportQuery = `kind=CLEANING&keyword=${encodeURIComponent(cleaningDescription)}`;
      for (const token of [adminToken, tokens.r6]) {
        const repairExport = await reqBinary(`/api/v1/work-orders/export?${repairExportQuery}`, token);
        expect(repairExport.status).toBe(200);
        const repairSheet = XLSX.utils.sheet_to_csv(
          XLSX.read(repairExport.buffer, { type: 'buffer' }).Sheets['第1页'],
        );
        expect(repairSheet).toContain(archivedDescription);
        expect(repairSheet).toContain(cancelledDescription);
        expect(repairSheet).not.toContain(newDoor);
        expect(repairSheet).not.toContain(plainPhone);
        expect(repairSheet).not.toContain(maskedPhone);
        expect(repairSheet).not.toContain(tenantName);
        expect(repairSheet).not.toContain(maskedName);

        const cleaningExport = await reqBinary(`/api/v1/work-orders/export?${cleaningExportQuery}`, token);
        expect(cleaningExport.status).toBe(200);
        const cleaningSheet = XLSX.utils.sheet_to_csv(
          XLSX.read(cleaningExport.buffer, { type: 'buffer' }).Sheets['第1页'],
        );
        expect(cleaningSheet).toContain(cleaningDescription);
        expect(cleaningSheet).not.toContain(newDoor);
        expect(cleaningSheet).not.toContain(plainPhone);
        expect(cleaningSheet).not.toContain(maskedPhone);
        expect(cleaningSheet).not.toContain(tenantName);
        expect(cleaningSheet).not.toContain(maskedName);
      }

      // 新店范围：迁移到新店的在途工单仍按本店授权看到当前租客信息。
      await switchScope(adminToken, { mode: 'STORE', storeId: DEMO_IDS.storeXuhui });
      const currentQuery = `kind=REPAIR&keyword=${encodeURIComponent(currentDescription)}`;
      const adminCurrentRow = rowsOf(await listOrders(adminToken, currentQuery)).find((row) => row.id === currentId);
      expect(adminCurrentRow).toMatchObject({
        id: currentId,
        storeId: DEMO_IDS.storeXuhui,
        customerPhone: plainPhone,
        customerName: tenantName,
        doorNumber: newDoor,
      });
      expect(adminCurrentRow?.roomLabel).toContain(newDoor);
      const currentExport = await reqBinary(`/api/v1/work-orders/export?${currentQuery}`, adminToken);
      expect(currentExport.status).toBe(200);
      const currentSheet = XLSX.utils.sheet_to_csv(
        XLSX.read(currentExport.buffer, { type: 'buffer' }).Sheets['第1页'],
      );
      expect(currentSheet).toContain(currentDescription);
      expect(currentSheet).toContain(newDoor);
      expect(currentSheet).toContain(plainPhone);

      // 新店范围导出看不到旧店终态历史单。
      const newStoreRepairExport = await reqBinary(
        `/api/v1/work-orders/export?kind=REPAIR&keyword=${encodeURIComponent(formTag)}`,
        adminToken,
      );
      expect(newStoreRepairExport.status).toBe(200);
      const newStoreRepairSheet = XLSX.utils.sheet_to_csv(
        XLSX.read(newStoreRepairExport.buffer, { type: 'buffer' }).Sheets['第1页'],
      );
      expect(newStoreRepairSheet).toContain(currentDescription);
      expect(newStoreRepairSheet).not.toContain(archivedDescription);
      expect(newStoreRepairSheet).not.toContain(cancelledDescription);
      expect(newStoreRepairSheet).not.toContain(cleaningDescription);
      const newStoreCleaningExport = await reqBinary(
        `/api/v1/work-orders/export?kind=CLEANING&keyword=${encodeURIComponent(formTag)}`,
        adminToken,
      );
      expect(newStoreCleaningExport.status).toBe(200);
      const newStoreCleaningSheet = XLSX.utils.sheet_to_csv(
        XLSX.read(newStoreCleaningExport.buffer, { type: 'buffer' }).Sheets['第1页'],
      );
      expect(newStoreCleaningSheet).not.toContain(cleaningDescription);

      // 新店普通工单账号：本店当前租客仍按自身字段权限显示掩码电话与姓名。
      const storeCurrentRow = rowsOf(await listOrders(tokens.r15, currentQuery)).find((row) => row.id === currentId);
      expect(storeCurrentRow).toMatchObject({
        id: currentId,
        storeId: DEMO_IDS.storeXuhui,
        customerPhone: maskedPhone,
        customerName: tenantName,
        doorNumber: newDoor,
      });
      expect(rowsOf(await listOrders(tokens.r15, terminalQuery))).toHaveLength(0);
    } finally {
      await switchScope(adminToken, { mode: 'COMPANY' });
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.storeFront.update({ where: { id: DEMO_IDS.storeXuhui }, data: { houseCodePrefix: gatePrefix.houseCodePrefix } }));
    }
  });

  it('巡房转维修选房限定任务房源，并发转换只允许一张维修单', async () => {
    const housingA = await createHousing(DEMO_IDS.storePudong, `测试-勿用 巡房A${stamp}`);
    await createHousing(DEMO_IDS.storePudong, `测试-勿用 巡房B${stamp}`);
    const fallbackTask = await req('POST', '/api/v1/patrol/tasks', {
      token: adminToken,
      body: {
        housingId: housingA.housingId,
        roomAddress: `测试-勿用 巡房仅房源${stamp}`,
        storeId: DEMO_IDS.storePudong,
        inspectorName: '测试-勿用 巡检员',
        scheduledDate: '2026-11-30',
        remark: `测试-勿用 巡房仅房源${stamp}`,
      },
    });
    expect(fallbackTask.status).toBe(201);
    const fallbackTaskId = (fallbackTask.json?.data as { id: string }).id;
    patrolTaskIds.push(fallbackTaskId);
    await reportPatrolIssue(fallbackTaskId);
    const converted = await req('POST', `/api/v1/patrol/tasks/${fallbackTaskId}/convert-repair`, {
      token: adminToken,
    });
    expect(converted.status).toBe(200);
    const fallbackOrderId = (converted.json?.data as { workOrderId: string }).workOrderId;
    orderIds.push(fallbackOrderId);
    const fallbackOrder = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.repairWorkOrder.findUnique({ where: { id: fallbackOrderId }, select: { roomId: true } }),
    );
    expect(fallbackOrder?.roomId).toBe(housingA.roomId);

    const makeTask = (roomId: string) => req('POST', '/api/v1/patrol/tasks', {
      token: adminToken, body: {
        housingId: housingA.housingId, roomId, storeId: DEMO_IDS.storePudong,
        roomAddress: housingA.doorNumber, inspectorName: '测试-勿用', scheduledDate: '2026-11-30',
      },
    });
    expect((await makeTask(moneyRoomId)).status).toBe(400);
    const originalTask = await makeTask(housingA.roomId);
    expect(originalTask.status).toBe(201);
    const originalId = (originalTask.json?.data as { id: string }).id;
    patrolTaskIds.push(originalId);
    await reportPatrolIssue(originalId);
    const replacement = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.room.update({ where: { id: housingA.roomId }, data: { deletedAt: new Date() } });
      return tx.room.create({ data: {
        companyId: DEMO_IDS.companyAlpha, housingId: housingA.housingId, storeId: DEMO_IDS.storePudong,
        businessType: 'WHOLE', houseCode: `${housingA.houseCode}B`, roomNumber: 'B', pricingAmount: '2800',
      } });
    });
    roomIds.push(replacement.id);
    const fallback = await req('POST', `/api/v1/patrol/tasks/${originalId}/convert-repair`, { token: tokens.r3 });
    expect(fallback.status).toBe(200);
    const replacementOrderId = (fallback.json?.data as { workOrderId: string }).workOrderId;
    orderIds.push(replacementOrderId);
    const replacementOrder = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.repairWorkOrder.findUniqueOrThrow({ where: { id: replacementOrderId } }));
    expect(replacementOrder.roomId).toBe(replacement.id);

    const duplicateTask = await req('POST', '/api/v1/patrol/tasks', {
      token: adminToken,
      body: {
        roomId: moneyRoomId,
        roomAddress: `测试-勿用 巡房并发${stamp}`,
        storeId: DEMO_IDS.storePudong,
        inspectorName: '测试-勿用 巡检员',
        scheduledDate: '2026-11-30',
        remark: `测试-勿用 巡房并发${stamp}`,
      },
    });
    expect(duplicateTask.status).toBe(201);
    const duplicateTaskId = (duplicateTask.json?.data as { id: string }).id;
    patrolTaskIds.push(duplicateTaskId);
    await reportPatrolIssue(duplicateTaskId);
    const [first, second] = await Promise.all([
      req('POST', `/api/v1/patrol/tasks/${duplicateTaskId}/convert-repair`, { token: adminToken }),
      req('POST', `/api/v1/patrol/tasks/${duplicateTaskId}/convert-repair`, { token: adminToken }),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    const success = first.status === 200 ? first : second;
    const successOrderId = (success.json?.data as { workOrderId: string }).workOrderId;
    orderIds.push(successOrderId);
    const createdCount = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.repairWorkOrder.count({ where: { id: successOrderId } }),
    );
    expect(createdCount).toBe(1);
    const taskAfter = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.patrolTask.findUnique({ where: { id: duplicateTaskId }, select: { convertedWorkOrderId: true } }),
    );
    expect(taskAfter?.convertedWorkOrderId).toBe(successOrderId);

    // 原房间已删除且任务没有房源时，不得回退到权限范围内任意房间。
    const orphanTask = await req('POST', '/api/v1/patrol/tasks', {
      token: adminToken,
      body: {
        roomId: moneyRoomId,
        roomAddress: `测试-勿用 巡房孤房${stamp}`,
        storeId: DEMO_IDS.storePudong,
        inspectorName: '测试-勿用 巡检员',
        scheduledDate: '2026-11-30',
        remark: `测试-勿用 巡房孤房${stamp}`,
      },
    });
    expect(orphanTask.status).toBe(201);
    const orphanTaskId = (orphanTask.json?.data as { id: string }).id;
    patrolTaskIds.push(orphanTaskId);
    await reportPatrolIssue(orphanTaskId);
    const orphanRoom = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const task = await tx.patrolTask.findUnique({ where: { id: orphanTaskId }, select: { roomId: true } });
      return task?.roomId ?? null;
    });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.patrolTask.update({ where: { id: orphanTaskId }, data: { housingId: null } });
      if (orphanRoom) {
        await tx.room.update({ where: { id: orphanRoom }, data: { deletedAt: new Date() } });
      }
    });
    const orphanConverted = await req('POST', `/api/v1/patrol/tasks/${orphanTaskId}/convert-repair`, {
      token: adminToken,
    });
    expect(orphanConverted.status).toBe(400);
  });

  it('跨店有权操作者可巡房转单与显式派单，跨店目标人员或失去门店范围操作者仍返回404', async () => {
    const xuhuiCase = await createHousing(DEMO_IDS.storeXuhui, `测试-勿用 跨店巡房派单${stamp}`);

    // 1. 公司管理员（隶属浦东门店，COMPANY 模式）在徐汇门店巡房转单应成功（S3 主路径）
    const okPatrol = await req('POST', '/api/v1/patrol/tasks', {
      token: adminToken,
      body: {
        housingId: xuhuiCase.housingId,
        roomId: xuhuiCase.roomId,
        roomAddress: xuhuiCase.doorNumber,
        storeId: DEMO_IDS.storeXuhui,
        butlerMemberId: memberIds.r8,
        inspectorName: '测试-勿用 徐汇巡检员',
        scheduledDate: '2026-12-01',
        remark: `测试-勿用 跨店转单成功${stamp}`,
      },
    });
    expect(okPatrol.status).toBe(201);
    const okPatrolId = (okPatrol.json?.data as { id: string }).id;
    patrolTaskIds.push(okPatrolId);
    await reportPatrolIssue(okPatrolId);

    const converted = await req('POST', `/api/v1/patrol/tasks/${okPatrolId}/convert-repair`, {
      token: adminToken,
      body: {},
    });
    expect(converted.status).toBe(200);
    const convertedOrderId = (converted.json?.data as { workOrderId: string }).workOrderId;
    expect(typeof convertedOrderId).toBe('string');
    orderIds.push(convertedOrderId);
    const convertedOrder = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.repairWorkOrder.findUniqueOrThrow({
        where: { id: convertedOrderId },
        select: {
          storeId: true,
          roomId: true,
          dispatcherMemberId: true,
          butlerMemberId: true,
        },
      }),
    );
    expect(convertedOrder).toEqual({
      storeId: DEMO_IDS.storeXuhui,
      roomId: xuhuiCase.roomId,
      dispatcherMemberId: DEMO_IDS.memberAlphaAdmin,
      butlerMemberId: memberIds.r8,
    });

    // 2. 跨店管家巡房转单仍必须返回 404 并回滚占用标记
    const badButlerPatrol = await req('POST', '/api/v1/patrol/tasks', {
      token: adminToken,
      body: {
        housingId: xuhuiCase.housingId,
        roomId: xuhuiCase.roomId,
        roomAddress: xuhuiCase.doorNumber,
        storeId: DEMO_IDS.storeXuhui,
        butlerMemberId: memberIds.r5,
        inspectorName: '测试-勿用 跨店管家',
        scheduledDate: '2026-12-01',
      },
    });
    expect(badButlerPatrol.status).toBe(201);
    const badButlerPatrolId = (badButlerPatrol.json?.data as { id: string }).id;
    patrolTaskIds.push(badButlerPatrolId);
    await reportPatrolIssue(badButlerPatrolId);

    const badButlerConverted = await req('POST', `/api/v1/patrol/tasks/${badButlerPatrolId}/convert-repair`, {
      token: adminToken,
      body: {},
    });
    expect(badButlerConverted.status).toBe(404);
    expect(badButlerConverted.json?.error?.message).toBe('工单管家不存在、已调店或已停用');
    const badButlerTaskAfter = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.patrolTask.findUniqueOrThrow({
        where: { id: badButlerPatrolId },
        select: { convertedWorkOrderId: true },
      }),
    );
    expect(badButlerTaskAfter.convertedWorkOrderId).toBeNull();

    // 3. 公司管理员跨店显式派单给目标门店在职人员应成功
    const explicitOrderId = await createOrder({
      roomId: xuhuiCase.roomId,
      storeId: DEMO_IDS.storeXuhui,
      description: `${formTag} 跨店显式派单${stamp}`,
      collectCost: '15.00',
    });
    const explicitDispatched = await req('POST', `/api/v1/work-orders/${explicitOrderId}/transition`, {
      token: adminToken,
      body: {
        nextStatus: 'DISPATCHED',
        assigneeMemberId: memberIds.r8,
        version: 1,
      },
    });
    expect(explicitDispatched.status).toBe(200);
    const explicitOrderAfter = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.repairWorkOrder.findUniqueOrThrow({
        where: { id: explicitOrderId },
        select: {
          orderStatus: true,
          dispatcherMemberId: true,
          assigneeMemberId: true,
        },
      }),
    );
    expect(explicitOrderAfter).toEqual({
      orderStatus: 'DISPATCHED',
      dispatcherMemberId: DEMO_IDS.memberAlphaAdmin,
      assigneeMemberId: memberIds.r8,
    });

    // 4. 派单人并发调店、停用或切出目标门店工作上下文仍返回 404
    const makeTenant = (overrides: Partial<TenantContext>): TenantContext => ({
      userId: DEMO_IDS.userAdmin,
      memberId: DEMO_IDS.memberAlphaAdmin,
      companyId: DEMO_IDS.companyAlpha,
      sessionId: randomUUID(),
      storeId: DEMO_IDS.storePudong,
      groupId: null,
      cityId: DEMO_IDS.cityShanghai,
      positionId: DEMO_IDS.posAlphaStoreMgr,
      isSuperManager: false,
      dataRange: 'STORE',
      visibleRangePolicy: DEFAULT_VISIBLE_RANGE,
      fieldMaskingConfig: {},
      authCodes: [AUTH_CODES.WORKORDER_REPAIR_MANAGE],
      displayName: '测试派单人',
      phoneMasked: '138****0000',
      requestId: `req-${stamp}`,
      ...overrides,
    });

    const staleSingleStoreTenant = makeTenant({
      memberId: memberIds.r8,
      storeId: DEMO_IDS.storePudong,
      dataRange: 'STORE',
      isSuperManager: false,
    });
    await expect(
      tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        assertWorkOrderDispatcherEligible(tx, staleSingleStoreTenant, DEMO_IDS.storePudong, '派单人'),
      ),
    ).rejects.toMatchObject({ status: 404, message: '派单人不存在、已调店或已停用' });

    const adminScopedToPudongTenant = makeTenant({
      memberId: DEMO_IDS.memberAlphaAdmin,
      storeId: DEMO_IDS.storePudong,
      isSuperManager: true,
      dataRange: 'COMPANY',
      workContextOptions: {
        canSelectCompany: true,
        canSelectCity: true,
        stores: [
          { id: DEMO_IDS.storePudong, storeName: '浦东店', cityId: DEMO_IDS.cityShanghai, cityName: '上海' },
          { id: DEMO_IDS.storeXuhui, storeName: '徐汇店', cityId: DEMO_IDS.cityShanghai, cityName: '上海' },
        ],
        context: {
          workScopeMode: 'STORE',
          currentWorkCityId: DEMO_IDS.cityShanghai,
          currentWorkStoreId: DEMO_IDS.storePudong,
        },
      },
    });
    await expect(
      tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        assertWorkOrderDispatcherEligible(tx, adminScopedToPudongTenant, DEMO_IDS.storeXuhui, '派单人'),
      ),
    ).rejects.toMatchObject({ status: 404, message: '派单人不存在、已调店或已停用' });

    const disabledDispatcherTenant = makeTenant({
      memberId: memberIds.r13,
      storeId: DEMO_IDS.storePudong,
      dataRange: 'STORE',
      isSuperManager: false,
    });
    try {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.companyMember.update({
          where: { id: memberIds.r13 },
          data: { isDisabled: true },
        });
      });
      await expect(
        tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
          assertWorkOrderDispatcherEligible(tx, disabledDispatcherTenant, DEMO_IDS.storePudong, '派单人'),
        ),
      ).rejects.toMatchObject({ status: 404, message: '派单人不存在、已调店或已停用' });
    } finally {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.companyMember.update({
          where: { id: memberIds.r13 },
          data: { isDisabled: false },
        });
      });
    }
  });

  it('改门牌收结仅取消仍在原房源的失效申请，不影响已换到他房的有效申请', async () => {
    const originalGate = await readAuditGatePayload();
    const housingA = await createHousing(DEMO_IDS.storePudong, `测试-勿用 原门A${stamp}`);
    const housingB = await createHousing(DEMO_IDS.storePudong, `测试-勿用 新门B${stamp}`);
    const newDoorA = `测试-勿用 改门A${stamp}`;
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: true });

      const w1 = await createOrder({
        roomId: housingA.roomId,
        storeId: DEMO_IDS.storePudong,
        description: `${formTag} 原房入账W1`,
        collectCost: '31.00',
      });
      const w2 = await createOrder({
        roomId: housingA.roomId,
        storeId: DEMO_IDS.storePudong,
        description: `${formTag} 换房入账W2`,
        collectCost: '42.00',
      });

      const appARes = await req('POST', `/api/v1/work-orders/${w1}/post-to-finance`, {
        token: adminToken,
        body: { version: 1 },
      });
      expect(appARes.status).toBe(200);
      const appA = (appARes.json?.data as { approvalId: string }).approvalId;

      // W2 未申请入账前换到同店房源 B 并申请入账。
      const movedW2 = await req('PATCH', `/api/v1/work-orders/${w2}`, {
        token: adminToken,
        body: { roomId: housingB.roomId, version: 1 },
      });
      expect(movedW2.status).toBe(200);
      const appBRes = await req('POST', `/api/v1/work-orders/${w2}/post-to-finance`, {
        token: adminToken,
        body: { version: 2 },
      });
      expect(appBRes.status).toBe(200);
      const appB = (appBRes.json?.data as { approvalId: string }).approvalId;

      const housingAInfo = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.housing.findUniqueOrThrow({ where: { id: housingA.housingId }, select: { version: true } }),
      );
      const doorChanged = await req('PATCH', `/api/v1/housings/${housingA.housingId}`, {
        token: adminToken,
        body: { mode: 'UPDATE', version: housingAInfo.version, doorNumber: newDoorA },
      });
      expect(doorChanged.status).toBe(200);

      const [w1After, w2After, appAAfter, appBAfter] = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        Promise.all([
          tx.repairWorkOrder.findUniqueOrThrow({
            where: { id: w1 },
            select: { creditPostStatus: true, creditPostApprovalId: true },
          }),
          tx.repairWorkOrder.findUniqueOrThrow({
            where: { id: w2 },
            select: { roomId: true, creditPostStatus: true, creditPostApprovalId: true },
          }),
          tx.approvalInstance.findUniqueOrThrow({ where: { id: appA }, select: { auditStatus: true } }),
          tx.approvalInstance.findUniqueOrThrow({ where: { id: appB }, select: { auditStatus: true } }),
        ]),
      );
      expect(w1After).toEqual({ creditPostStatus: 'WAIVED', creditPostApprovalId: null });
      expect(appAAfter.auditStatus).toBe('CANCELLED');
      expect(w2After).toEqual({
        roomId: housingB.roomId,
        creditPostStatus: 'PENDING_POST',
        creditPostApprovalId: appB,
      });
      expect(appBAfter.auditStatus).toBe('PENDING');

      // 直接以候选条件调用收结函数复核：已换出到房源 B 的 W2 绝不会被取消实例。
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        cancelRoomCreditPostApprovals(tx, {
          id: { in: [w2] },
          room: { housingId: housingA.housingId },
          deletedAt: null,
        }),
      );
      const appBStillPending = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.approvalInstance.findUniqueOrThrow({ where: { id: appB }, select: { auditStatus: true } }),
      );
      expect(appBStillPending.auditStatus).toBe('PENDING');

      // 房源 B 上的有效实例可正常批准并按房源 B 门牌出账。
      const approvedB = await req('POST', `/api/v1/approvals/${appB}/decision`, {
        token: adminToken,
        body: { decision: 'APPROVE', version: 1 },
      });
      expect(approvedB.status).toBe(200);
      const w2BillDetail = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        const order = await tx.repairWorkOrder.findUniqueOrThrow({
          where: { id: w2 },
          include: { room: { include: { housing: { include: { community: true } } } } },
        });
        const bill = await tx.financeBill.findUniqueOrThrow({
          where: { id: order.financeBillId! },
          select: { propertyAddressSnapshot: true, roomId: true },
        });
        return {
          bill,
          expectedAddress: `${order.room.housing.community.communityName} ${housingB.doorNumber} ${order.room.roomNumber}`,
        };
      });
      expect(w2BillDetail.bill.roomId).toBe(housingB.roomId);
      expect(w2BillDetail.bill.propertyAddressSnapshot).toBe(w2BillDetail.expectedAddress);

      // 并发测试：房源 A 改门牌 与 W_race 换房到 B 后申请入账同时执行，不产生工单 PENDING_POST 却实例 CANCELLED 的半成品。
      const wRace = await createOrder({
        roomId: housingA.roomId,
        storeId: DEMO_IDS.storePudong,
        description: `${formTag} 并发换房改门牌`,
        collectCost: '55.00',
      });
      const housingAInfo2 = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.housing.findUniqueOrThrow({ where: { id: housingA.housingId }, select: { version: true } }),
      );
      const moveAndApply = async () => {
        const moved = await req('PATCH', `/api/v1/work-orders/${wRace}`, {
          token: adminToken,
          body: { roomId: housingB.roomId, version: 1 },
        });
        if (moved.status !== 200) return { movedStatus: moved.status, appliedStatus: null, approvalId: null };
        const applied = await req('POST', `/api/v1/work-orders/${wRace}/post-to-finance`, {
          token: adminToken,
          body: { version: 2 },
        });
        return {
          movedStatus: moved.status,
          appliedStatus: applied.status,
          approvalId: applied.status === 200 ? ((applied.json?.data as { approvalId: string }).approvalId) : null,
        };
      };
      const [raceDoor, raceMove] = await Promise.all([
        req('PATCH', `/api/v1/housings/${housingA.housingId}`, {
          token: adminToken,
          body: { mode: 'UPDATE', version: housingAInfo2.version, doorNumber: `${newDoorA}-2` },
        }),
        moveAndApply(),
      ]);
      expect(raceDoor.status).toBe(200);
      expect(raceMove.movedStatus).toBe(200);
      expect(raceMove.appliedStatus).toBe(200);
      const [raceOrderAfter, raceAppAfter] = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        Promise.all([
          tx.repairWorkOrder.findUniqueOrThrow({
            where: { id: wRace },
            select: { roomId: true, creditPostStatus: true, creditPostApprovalId: true },
          }),
          tx.approvalInstance.findUniqueOrThrow({
            where: { id: raceMove.approvalId! },
            select: { auditStatus: true },
          }),
        ]),
      );
      expect(raceOrderAfter).toEqual({
        roomId: housingB.roomId,
        creditPostStatus: 'PENDING_POST',
        creditPostApprovalId: raceMove.approvalId,
      });
      expect(raceAppAfter.auditStatus).toBe('PENDING');
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it.each([
    { scenario: '没有历史待批实例', hasHistoricalApproval: false },
    { scenario: '有一条历史待批实例', hasHistoricalApproval: true },
  ])('入账绑定实例已取消、$scenario，重提成功并绑定新实例', async ({ scenario, hasHistoricalApproval }) => {
    const originalGate = await readAuditGatePayload();
    const housing = await createHousing(DEMO_IDS.storePudong, `测试-勿用 ${scenario}${stamp}`);
    try {
      await putAuditGatePayload({ ...originalGate, repairPreAudit: false, repairCreditPost: true });
      const workOrderId = await createOrder({
        roomId: housing.roomId,
        storeId: DEMO_IDS.storePudong,
        description: `${formTag} ${scenario}重提`,
        collectCost: '66.00',
      });
      const initialApplication = await req('POST', `/api/v1/work-orders/${workOrderId}/post-to-finance`, {
        token: adminToken,
        body: { version: 1 },
      });
      expect(initialApplication.status).toBe(200);
      const cancelledApprovalId = (initialApplication.json?.data as { approvalId: string }).approvalId;
      const historicalApproval = hasHistoricalApproval
        ? await createHistoricalCreditPostApproval(cancelledApprovalId)
        : null;
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.approvalInstance.update({
          where: { id: cancelledApprovalId },
          data: { auditStatus: 'CANCELLED', decidedAt: new Date(), version: { increment: 1 } },
        }),
      );
      const pendingApprovalWhere = {
        bizScene: 'REPAIR_CREDIT_POST',
        bizEntityType: 'RepairWorkOrder',
        bizEntityId: workOrderId,
        auditStatus: { in: ['PENDING', 'IN_REVIEW'] },
      } satisfies Prisma.ApprovalInstanceWhereInput;
      const [orderBefore, pendingBefore] = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        Promise.all([
          tx.repairWorkOrder.findUniqueOrThrow({
            where: { id: workOrderId },
            select: { creditPostStatus: true, creditPostApprovalId: true },
          }),
          tx.approvalInstance.findMany({ where: pendingApprovalWhere, select: { id: true } }),
        ]),
      );
      expect(orderBefore).toEqual({
        creditPostStatus: 'PENDING_POST',
        creditPostApprovalId: cancelledApprovalId,
      });
      expect(pendingBefore).toEqual(historicalApproval ? [historicalApproval] : []);

      const reapplied = await req('POST', `/api/v1/work-orders/${workOrderId}/post-to-finance`, {
        token: adminToken,
        body: { version: 2 },
      });
      expect(reapplied.status).toBe(200);
      const newApprovalId = (reapplied.json?.data as { approvalId: string }).approvalId;
      expect(newApprovalId).not.toBe(cancelledApprovalId);
      const [orderAfter, pendingAfter] = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        Promise.all([
          tx.repairWorkOrder.findUniqueOrThrow({
            where: { id: workOrderId },
            select: { creditPostStatus: true, creditPostApprovalId: true },
          }),
          tx.approvalInstance.findMany({ where: pendingApprovalWhere, select: { id: true } }),
        ]),
      );
      expect(orderAfter).toEqual({
        creditPostStatus: 'PENDING_POST',
        creditPostApprovalId: newApprovalId,
      });
      expect(pendingAfter).toEqual([{ id: newApprovalId }]);
      if (historicalApproval) {
        const historicalApprovalAfter = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
          tx.approvalInstance.findUniqueOrThrow({ where: { id: historicalApproval.id }, select: { auditStatus: true } }),
        );
        expect(historicalApprovalAfter.auditStatus).toBe('CANCELLED');
      }
    } finally {
      await putAuditGatePayload(originalGate);
    }
  });

  it('合法跨店派单支持分店或跨店继任人交接，保留管家执行人本店校验且忽略已取消工单', async () => {
    const crossAuthCodes = [
      AUTH_CODES.WORKORDER_REPAIR_MANAGE,
      AUTH_CODES.LEASE_HOUSING_VIEW,
      AUTH_CODES.LEASE_HOUSING_WRITE,
    ];
    await createStaff({
      key: 'dc1',
      roleName: '跨店派单离职A',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storePudong,
      visibleStoreIds: [DEMO_IDS.storePudong, DEMO_IDS.storeXuhui],
      authCodes: crossAuthCodes,
    });
    await createStaff({
      key: 'dc2',
      roleName: '跨店派单离职B',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storePudong,
      visibleStoreIds: [DEMO_IDS.storePudong, DEMO_IDS.storeXuhui],
      authCodes: crossAuthCodes,
    });
    await createStaff({
      key: 'dc3',
      roleName: '跨店取消不阻塞',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storePudong,
      visibleStoreIds: [DEMO_IDS.storePudong, DEMO_IDS.storeXuhui],
      authCodes: crossAuthCodes,
    });
    await createStaff({
      key: 'dpcs',
      roleName: '浦东公司级继任人',
      dataRange: 'COMPANY',
      storeId: DEMO_IDS.storePudong,
      visibleStoreIds: [DEMO_IDS.storePudong, DEMO_IDS.storeXuhui],
      authCodes: [AUTH_CODES.WORKORDER_REPAIR_MANAGE],
    });
    await createStaff({
      key: 'dbh',
      roleName: '本店管家执行人',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storePudong,
      authCodes: [AUTH_CODES.WORKORDER_REPAIR_MANAGE],
    });
    await createStaff({
      key: 'dxc',
      roleName: '徐汇公司级成员',
      dataRange: 'COMPANY',
      storeId: DEMO_IDS.storeXuhui,
      visibleStoreIds: [DEMO_IDS.storePudong, DEMO_IDS.storeXuhui],
      authCodes: [AUTH_CODES.WORKORDER_REPAIR_MANAGE],
    });
    await createStaff({
      key: 'dview',
      roleName: '跨店可见无工单管理权限',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storePudong,
      visibleStoreIds: [DEMO_IDS.storePudong, DEMO_IDS.storeXuhui],
      authCodes: [AUTH_CODES.LEASE_HOUSING_VIEW],
    });

    const pudongCase = await createHousing(DEMO_IDS.storePudong, `测试-勿用 浦东交接${stamp}`);
    const xuhuiCase = await createHousing(DEMO_IDS.storeXuhui, `测试-勿用 徐汇交接${stamp}`);

    const convertPatrolAs = async (
      actorToken: string,
      storeId: string,
      housingId: string,
      roomId: string,
      doorNumber: string,
      butlerMemberId: string,
      label: string,
    ) => {
      const created = await req('POST', '/api/v1/patrol/tasks', {
        token: adminToken,
        body: {
          housingId,
          roomId,
          roomAddress: doorNumber,
          storeId,
          butlerMemberId,
          inspectorName: '测试-勿用 跨店巡检',
          scheduledDate: '2026-12-02',
          remark: `${formTag} ${label}`,
        },
      });
      expect(created.status).toBe(201);
      const taskId = (created.json?.data as { id: string }).id;
      patrolTaskIds.push(taskId);
      await reportPatrolIssue(taskId);
      await switchScope(actorToken, { mode: 'STORE', storeId });
      const converted = await req('POST', `/api/v1/patrol/tasks/${taskId}/convert-repair`, {
        token: actorToken,
        body: {},
      });
      expect(converted.status).toBe(200);
      const workOrderId = (converted.json?.data as { workOrderId: string }).workOrderId;
      orderIds.push(workOrderId);
      return workOrderId;
    };

    // 1. 跨店派单两店各一单：单店继任人缺省时 409 回滚；按店指定 workOrderStoreSuccessors 时 200 成功。
    const woP1 = await convertPatrolAs(
      tokens.dc1,
      DEMO_IDS.storePudong,
      pudongCase.housingId,
      pudongCase.roomId,
      pudongCase.doorNumber,
      memberIds.r14,
      '浦东单1',
    );
    const woX1 = await convertPatrolAs(
      tokens.dc1,
      DEMO_IDS.storeXuhui,
      xuhuiCase.housingId,
      xuhuiCase.roomId,
      xuhuiCase.doorNumber,
      memberIds.r8,
      '徐汇单1',
    );
    const missingXuhuiSucc = await req('POST', `/api/v1/org/members/${memberIds.dc1}/resign-transfer`, {
      token: adminToken,
      body: { successorMemberId: memberIds.r14, leaveDate: '2026-11-30' },
    });
    expect(missingXuhuiSucc.status).toBe(409);
    const defaultWithoutPermission = await req('POST', `/api/v1/org/members/${memberIds.dc1}/resign-transfer`, {
      token: adminToken,
      body: { successorMemberId: memberIds.dview, leaveDate: '2026-11-30' },
    });
    expect(defaultWithoutPermission.status).toBe(409);
    const storeWithoutPermission = await req('POST', `/api/v1/org/members/${memberIds.dc1}/resign-transfer`, {
      token: adminToken,
      body: {
        successorMemberId: memberIds.r14,
        workOrderStoreSuccessors: { [DEMO_IDS.storeXuhui]: memberIds.dview },
        leaveDate: '2026-11-30',
      },
    });
    expect(storeWithoutPermission.status).toBe(409);
    const [d1StillActive, woP1RolledBack, woX1RolledBack] = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      Promise.all([
        tx.companyMember.findUniqueOrThrow({ where: { id: memberIds.dc1 }, select: { employmentStatus: true } }),
        tx.repairWorkOrder.findUniqueOrThrow({ where: { id: woP1 }, select: { dispatcherMemberId: true } }),
        tx.repairWorkOrder.findUniqueOrThrow({ where: { id: woX1 }, select: { dispatcherMemberId: true } }),
      ]),
    );
    expect(d1StillActive.employmentStatus).toBe('ACTIVE');
    expect(woP1RolledBack.dispatcherMemberId).toBe(memberIds.dc1);
    expect(woX1RolledBack.dispatcherMemberId).toBe(memberIds.dc1);

    const splitHandover = await req('POST', `/api/v1/org/members/${memberIds.dc1}/resign-transfer`, {
      token: adminToken,
      body: {
        successorMemberId: memberIds.r14,
        workOrderStoreSuccessors: { [DEMO_IDS.storeXuhui]: memberIds.r8 },
        leaveDate: '2026-11-30',
        leaveReason: '测试-勿用 分店交接',
      },
    });
    expect(splitHandover.status).toBe(200);
    expect((splitHandover.json?.data as { transferredWorkOrders: number }).transferredWorkOrders).toBe(2);
    const [d1Resigned, woP1After, woX1After] = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      Promise.all([
        tx.companyMember.findUniqueOrThrow({ where: { id: memberIds.dc1 }, select: { employmentStatus: true } }),
        tx.repairWorkOrder.findUniqueOrThrow({
          where: { id: woP1 },
          select: { dispatcherMemberId: true, butlerMemberId: true },
        }),
        tx.repairWorkOrder.findUniqueOrThrow({
          where: { id: woX1 },
          select: { dispatcherMemberId: true, butlerMemberId: true },
        }),
      ]),
    );
    expect(d1Resigned.employmentStatus).toBe('RESIGNED');
    expect(woP1After).toEqual({ dispatcherMemberId: memberIds.r14, butlerMemberId: memberIds.r14 });
    expect(woX1After).toEqual({ dispatcherMemberId: memberIds.r8, butlerMemberId: memberIds.r8 });

    // 2. 单个具备跨店权限且归属浦东的继任人，可直接承接浦东本店管家/执行人 + 浦东与徐汇两店派单记录。
    const woP2 = await convertPatrolAs(
      tokens.dc2,
      DEMO_IDS.storePudong,
      pudongCase.housingId,
      pudongCase.roomId,
      pudongCase.doorNumber,
      memberIds.r14,
      '浦东单2',
    );
    const woX2 = await convertPatrolAs(
      tokens.dc2,
      DEMO_IDS.storeXuhui,
      xuhuiCase.housingId,
      xuhuiCase.roomId,
      xuhuiCase.doorNumber,
      memberIds.r8,
      '徐汇单2',
    );
    const woP2Owner = await createOrder({
      roomId: pudongCase.roomId,
      storeId: DEMO_IDS.storePudong,
      description: `${formTag} 本店管家执行人`,
      collectCost: '12.00',
      butlerMemberId: memberIds.dc2,
      assigneeMemberId: memberIds.dc2,
    });
    const singleCrossHandover = await req('POST', `/api/v1/org/members/${memberIds.dc2}/resign-transfer`, {
      token: adminToken,
      body: { successorMemberId: memberIds.dpcs, leaveDate: '2026-11-30' },
    });
    expect(singleCrossHandover.status).toBe(200);
    const [d2Resigned, woP2After, woX2After, woP2OwnerAfter] = await tenantPrisma.withTenant(
      DEMO_IDS.companyAlpha,
      (tx) =>
        Promise.all([
          tx.companyMember.findUniqueOrThrow({ where: { id: memberIds.dc2 }, select: { employmentStatus: true } }),
          tx.repairWorkOrder.findUniqueOrThrow({ where: { id: woP2 }, select: { dispatcherMemberId: true } }),
          tx.repairWorkOrder.findUniqueOrThrow({ where: { id: woX2 }, select: { dispatcherMemberId: true } }),
          tx.repairWorkOrder.findUniqueOrThrow({
            where: { id: woP2Owner },
            select: { butlerMemberId: true, assigneeMemberId: true },
          }),
        ]),
    );
    expect(d2Resigned.employmentStatus).toBe('RESIGNED');
    expect(woP2After.dispatcherMemberId).toBe(memberIds.dpcs);
    expect(woX2After.dispatcherMemberId).toBe(memberIds.dpcs);
    expect(woP2OwnerAfter).toEqual({
      butlerMemberId: memberIds.dpcs,
      assigneeMemberId: memberIds.dpcs,
    });

    // 3. 管家与执行人仍必须属于工单门店：归属徐汇的公司级管理员直接接管浦东管家/执行人应返回 409 回滚；指定浦东本店继任人后成功。
    const woButler = await createOrder({
      roomId: pudongCase.roomId,
      storeId: DEMO_IDS.storePudong,
      description: `${formTag} 管家本店约束`,
      collectCost: '18.00',
      butlerMemberId: memberIds.dbh,
      assigneeMemberId: memberIds.dbh,
    });
    const crossButlerBlocked = await req('POST', `/api/v1/org/members/${memberIds.dbh}/resign-transfer`, {
      token: adminToken,
      body: { successorMemberId: memberIds.dxc, leaveDate: '2026-11-30' },
    });
    expect(crossButlerBlocked.status).toBe(409);
    const [holderStillActive, woButlerRolledBack] = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      Promise.all([
        tx.companyMember.findUniqueOrThrow({
          where: { id: memberIds.dbh },
          select: { employmentStatus: true },
        }),
        tx.repairWorkOrder.findUniqueOrThrow({
          where: { id: woButler },
          select: { butlerMemberId: true, assigneeMemberId: true },
        }),
      ]),
    );
    expect(holderStillActive.employmentStatus).toBe('ACTIVE');
    expect(woButlerRolledBack).toEqual({
      butlerMemberId: memberIds.dbh,
      assigneeMemberId: memberIds.dbh,
    });

    const crossWithStoreButler = await req('POST', `/api/v1/org/members/${memberIds.dbh}/resign-transfer`, {
      token: adminToken,
      body: {
        successorMemberId: memberIds.dxc,
        workOrderStoreSuccessors: { [DEMO_IDS.storePudong]: memberIds.r14 },
        leaveDate: '2026-11-30',
      },
    });
    expect(crossWithStoreButler.status).toBe(200);
    const [holderResigned, woButlerAfter] = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      Promise.all([
        tx.companyMember.findUniqueOrThrow({
          where: { id: memberIds.dbh },
          select: { employmentStatus: true },
        }),
        tx.repairWorkOrder.findUniqueOrThrow({
          where: { id: woButler },
          select: { butlerMemberId: true, assigneeMemberId: true },
        }),
      ]),
    );
    expect(holderResigned.employmentStatus).toBe('RESIGNED');
    expect(woButlerAfter).toEqual({ butlerMemberId: memberIds.r14, assigneeMemberId: memberIds.r14 });

    // 4. 已取消工单不再阻塞离职交接。
    const woP3 = await convertPatrolAs(
      tokens.dc3,
      DEMO_IDS.storePudong,
      pudongCase.housingId,
      pudongCase.roomId,
      pudongCase.doorNumber,
      memberIds.r14,
      '浦东单3',
    );
    const woX3 = await convertPatrolAs(
      tokens.dc3,
      DEMO_IDS.storeXuhui,
      xuhuiCase.housingId,
      xuhuiCase.roomId,
      xuhuiCase.doorNumber,
      memberIds.r8,
      '徐汇已取消3',
    );
    const cancelX3 = await req('POST', `/api/v1/work-orders/${woX3}/transition`, {
      token: adminToken,
      body: { nextStatus: 'CANCELLED', version: 1 },
    });
    expect(cancelX3.status).toBe(200);
    const cancelledNotBlocking = await req('POST', `/api/v1/org/members/${memberIds.dc3}/resign-transfer`, {
      token: adminToken,
      body: { successorMemberId: memberIds.r14, leaveDate: '2026-11-30' },
    });
    expect(cancelledNotBlocking.status).toBe(200);
    expect((cancelledNotBlocking.json?.data as { transferredWorkOrders: number }).transferredWorkOrders).toBe(1);
    const [d3Resigned, woP3After, woX3After] = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      Promise.all([
        tx.companyMember.findUniqueOrThrow({ where: { id: memberIds.dc3 }, select: { employmentStatus: true } }),
        tx.repairWorkOrder.findUniqueOrThrow({ where: { id: woP3 }, select: { dispatcherMemberId: true } }),
        tx.repairWorkOrder.findUniqueOrThrow({ where: { id: woX3 }, select: { dispatcherMemberId: true } }),
      ]),
    );
    expect(d3Resigned.employmentStatus).toBe('RESIGNED');
    expect(woP3After.dispatcherMemberId).toBe(memberIds.r14);
    expect(woX3After.dispatcherMemberId).toBe(memberIds.dc3);
  });

  it('挂账入账后，预读仍为待挂账的旧流转不得写回处理中或改写已入账费用', async () => {
    const tag = `${formTag} 并发流转写回`;
    // 前置用例会软删 moneyRoomId，这里独占一套房源，避免依赖被其它用例改过的共享房间。
    const housing = await createHousing(DEMO_IDS.storePudong, `流转写回房${stamp}`);
    const id = await createOrder({
      roomId: housing.roomId,
      storeId: DEMO_IDS.storePudong,
      description: tag,
      collectCost: '100.00',
    });
    const orderNo = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0]?.orderNo as string;
    // 预读时仍是待挂账版本：申请已提交，工单尚未入账、没有关联账单。
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.repairWorkOrder.update({
        where: { id },
        data: { creditPostStatus: 'PENDING_POST', version: { increment: 1 } },
      });
    });
    const pendingRow = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.repairWorkOrder.findUniqueOrThrow({
        where: { id },
        select: {
          version: true,
          orderStatus: true,
          creditPostStatus: true,
          financeBillId: true,
          collectCost: true,
          responsibility: true,
        },
      }),
    );
    expect(pendingRow.creditPostStatus).toBe('PENDING_POST');
    expect(pendingRow.financeBillId).toBeNull();
    expect(pendingRow.orderStatus).toBe('SUBMITTED');

    let pending: ReturnType<typeof req> | undefined;
    let billId = '';
    try {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (holder) => {
        await holder.$queryRaw`SELECT id FROM repair_work_orders WHERE id = ${id}::uuid FOR UPDATE`;
        const [{ pid }] = await holder.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        // 旧流转按待挂账版本完成预读后，会阻塞在写回 UPDATE 的工单行锁上。
        pending = req('POST', `/api/v1/work-orders/${id}/transition`, {
          token: adminToken,
          body: { nextStatus: 'IN_PROGRESS', version: pendingRow.version },
        });
        const deadline = Date.now() + 3000;
        let blocked = false;
        while (Date.now() < deadline) {
          const [entry] = await tenantPrisma.runtime.$queryRaw<Array<{ waiting: boolean }>>`
            SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))) AS waiting
          `;
          if (entry.waiting) {
            blocked = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(blocked).toBe(true);

        // 审批在锁持有事务提交时入账：写 POSTED、账单和费用，但不推进业务状态、不加版本，
        // 复现「已入账但业务状态尚未推进」的历史行，确保拦截来自实际写回条件而不是预读。
        billId = randomUUID();
        await holder.financeBill.create({
          data: {
            id: billId,
            companyId: DEMO_IDS.companyAlpha,
            billCode: `ZD-TEST-${stamp}-${randomUUID().slice(0, 6).toUpperCase()}`,
            storeId: DEMO_IDS.storePudong,
            roomId: housing.roomId,
            workOrderId: id,
            sourceType: 'WORK_ORDER',
            tradeDirection: 'PAYABLE',
            counterpartyType: 'COMPANY',
            counterpartyName: '维修配件商',
            billTerm: `工单审结入账 ${orderNo}`,
            tradeDate: new Date('2026-11-30T00:00:00Z'),
            receivableAmount: '100.00',
            debtAmount: '100.00',
            billStatus: 'PENDING',
          },
        });
        await holder.repairWorkOrder.update({
          where: { id },
          data: { creditPostStatus: 'POSTED', financeBillId: billId },
        });
      });
      const blockedResult = await pending!;
      // 版本仍匹配，但实际写回条件已复核入账状态，未命中后整体回滚。
      expect(blockedResult.status).toBe(409);
      expect(blockedResult.json?.error?.message).toContain('version mismatch');
    } finally {
      await pending;
    }

    const after = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.repairWorkOrder.findUniqueOrThrow({
        where: { id },
        select: {
          orderStatus: true,
          creditPostStatus: true,
          financeBillId: true,
          version: true,
          collectCost: true,
          responsibility: true,
        },
      }),
    );
    expect(after.version).toBe(pendingRow.version);
    expect(after.orderStatus).toBe('SUBMITTED');
    expect(after.creditPostStatus).toBe('POSTED');
    expect(after.financeBillId).toBe(billId);
    expect(String(after.collectCost)).toBe('100');
    expect(after.responsibility).toBe(pendingRow.responsibility);
    const bills = await billsForOrder(orderNo);
    expect(bills).toHaveLength(1);
    expect(bills[0]?.id).toBe(billId);
    expect(Number(bills[0]?.receivableAmount)).toBe(100);

    // 费用与承担方同样不能借旧流转写回已入账工单。
    const rewrite = await req('POST', `/api/v1/work-orders/${id}/transition`, {
      token: adminToken,
      body: {
        nextStatus: 'IN_PROGRESS',
        version: pendingRow.version,
        collectCost: '999.00',
        responsibility: 'COMPANY',
      },
    });
    expect(rewrite.status).toBe(409);
    const afterRewrite = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.repairWorkOrder.findUniqueOrThrow({
        where: { id },
        select: { orderStatus: true, collectCost: true, financeBillId: true },
      }),
    );
    expect(afterRewrite.orderStatus).toBe('SUBMITTED');
    expect(String(afterRewrite.collectCost)).toBe('100');
    expect(afterRewrite.financeBillId).toBe(billId);
    expect(await billsForOrder(orderNo)).toHaveLength(1);
  });

  it('旧版本流转即使工单仍未入账也不能覆盖当前写回结果', async () => {
    const tag = `${formTag} 旧版本流转`;
    const housing = await createHousing(DEMO_IDS.storePudong, `旧版本流转房${stamp}`);
    const id = await createOrder({
      roomId: housing.roomId,
      storeId: DEMO_IDS.storePudong,
      description: tag,
      collectCost: '10.00',
    });
    const moved = await req('POST', `/api/v1/work-orders/${id}/transition`, {
      token: adminToken,
      body: { nextStatus: 'IN_PROGRESS', version: 1 },
    });
    expect(moved.status).toBe(200);
    const movedVersion = (moved.json?.data as { version: number }).version;
    expect(movedVersion).toBe(2);

    const stale = await req('POST', `/api/v1/work-orders/${id}/transition`, {
      token: adminToken,
      body: { nextStatus: 'COMPLETED_WAIT_CONFIRM', version: 1 },
    });
    expect(stale.status).toBe(409);
    expect(stale.json?.error?.message).toContain('version mismatch');
    const after = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.repairWorkOrder.findUniqueOrThrow({
        where: { id },
        select: { orderStatus: true, version: true, collectCost: true },
      }),
    );
    expect(after.orderStatus).toBe('IN_PROGRESS');
    expect(after.version).toBe(movedVersion);
    expect(String(after.collectCost)).toBe('10');
  });

  it('已入账工单只改状态的归档仍然允许，且不改费用、承担方与关联账单', async () => {
    const tag = `${formTag} 纯归档`;
    const housing = await createHousing(DEMO_IDS.storePudong, `纯归档房${stamp}`);
    const id = await createOrder({
      roomId: housing.roomId,
      storeId: DEMO_IDS.storePudong,
      description: tag,
      collectCost: '40.00',
      partsCost: '5.00',
    });
    const posted = await req('POST', `/api/v1/work-orders/${id}/post-to-finance`, {
      token: adminToken,
      body: { version: 1 },
    });
    expect(posted.status).toBe(200);
    const orderNo = rowsOf(await listOrders(adminToken, `keyword=${encodeURIComponent(tag)}`))[0]?.orderNo as string;
    const before = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.repairWorkOrder.findUniqueOrThrow({
        where: { id },
        select: {
          orderStatus: true,
          version: true,
          collectCost: true,
          partsCost: true,
          responsibility: true,
          financeBillId: true,
        },
      }),
    );
    expect(before.orderStatus).toBe('POSTED_TO_FINANCE');
    expect(before.financeBillId).toBeTruthy();
    const billsBefore = await billsForOrder(orderNo);
    expect(billsBefore).toHaveLength(1);
    expect(Number(billsBefore[0]?.receivableAmount)).toBe(40);

    const archived = await req('POST', `/api/v1/work-orders/${id}/transition`, {
      token: adminToken,
      body: { nextStatus: 'CLOSED_ARCHIVED', version: before.version },
    });
    expect(archived.status).toBe(200);
    const after = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.repairWorkOrder.findUniqueOrThrow({
        where: { id },
        select: {
          orderStatus: true,
          collectCost: true,
          partsCost: true,
          responsibility: true,
          financeBillId: true,
        },
      }),
    );
    expect(after.orderStatus).toBe('CLOSED_ARCHIVED');
    expect(String(after.collectCost)).toBe('40');
    expect(String(after.partsCost)).toBe('5');
    expect(after.responsibility).toBe(before.responsibility);
    expect(after.financeBillId).toBe(before.financeBillId);
    const billsAfter = await billsForOrder(orderNo);
    expect(billsAfter).toHaveLength(1);
    expect(billsAfter[0]?.id).toBe(billsBefore[0]?.id);
    expect(Number(billsAfter[0]?.receivableAmount)).toBe(40);
  });

});

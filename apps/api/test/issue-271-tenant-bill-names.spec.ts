import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { AUTH_CODES, buildDefaultPositionCorePermissions, normalizeCoreField3BizMatrix } from '@mengine/contracts';
import type { Prisma, TenantTxClient } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { hashPassword, maskPersonName, REDACTED_MONEY } from '@mengine/domain-rules';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

const companyId = DEMO_IDS.companyAlpha;
const storeId = DEMO_IDS.storePudong;
const tag = randomUUID().slice(0, 8);
const label = `测试-勿用-271-${tag}`;
const address = `${label} 房源`;
const authCodes = [
  AUTH_CODES.MODULE_HOME,
  AUTH_CODES.LEASE_HOUSING_VIEW,
  AUTH_CODES.FINANCE_BILL_CREATE,
  AUTH_CODES.FINANCE_BILL_VIEW,
  AUTH_CODES.FINANCE_FLOW_VIEW,
  AUTH_CODES.APPROVAL_BUSINESS_VIEW,
  AUTH_CODES.APPROVAL_AUDIT_ALERT_ACK,
];
const roles = ['hidden', 'visible', 'roomSalesman'] as const;
const amountRoles = ['amountVisible', 'amountHidden', 'depositHidden'] as const;
type Role = (typeof roles)[number] | (typeof amountRoles)[number];
type User = { token: string; memberId: string };
type BillRef = { id: string; billCode: string; counterpartyName: string };
type NamedRow = { id: string; counterpartyName: string };
const tenantName = (room: 'own' | 'other') => `${label} Alice Chen-${room}`;

describe('#271 员工读取各出口时统一按房间业务员及姓名字段权限脱敏', () => {
  let app: NestFastifyApplication | undefined;
  let prisma: TenantPrismaService | undefined;
  const userIds: string[] = [];
  const users = new Map<Role, User>();
  const housingId = randomUUID();
  const ledgerStoreId = randomUUID();
  const reversalStoreId = randomUUID();
  const roomIds = { own: randomUUID(), other: randomUUID() };
  const contractIds = { own: randomUUID(), other: randomUUID() };
  const approvalIds = { own: randomUUID(), other: randomUUID() };
  const billIds: string[] = [];
  const flowIds: string[] = [];
  let previousCompanyCore: { id: string; rulePayload: Prisma.InputJsonValue; updatedAt: Date } | undefined;
  let cycle: BillRef;
  let manual: BillRef;
  let futureCycle: BillRef;
  let futureManual: BillRef;
  let settlement: BillRef;
  let removed: BillRef;
  let wechatFlow: Awaited<ReturnType<typeof addFlow>>;
  let cashFlow: Awaited<ReturnType<typeof addFlow>>;
  let priceAlert: Awaited<ReturnType<typeof addAlert>>;
  let priceAlertForHidden: Awaited<ReturnType<typeof addAlert>>;
  let deleteAlert: Awaited<ReturnType<typeof addAlert>>;

  function request(token: string, path: string, method: 'GET' | 'POST' | 'PUT' = 'GET', payload?: object) {
    return app!.inject({
      method, url: `/api/v1${path}`, payload,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
  }

  async function read(token: string, path: string, method: 'GET' | 'POST' = 'GET') {
    const res = await request(token, path, method);
    expect(res.statusCode, `${path}: ${res.body}`).toBe(200);
    return res.json().data;
  }

  async function exportRows(token: string, path: string) {
    const res = await request(token, path);
    expect(res.statusCode, path).toBe(200);
    const workbook = XLSX.read(res.rawPayload, { type: 'buffer' });
    return XLSX.utils.sheet_to_json<Record<string, string>>(workbook.Sheets[workbook.SheetNames[0]]);
  }

  async function switchStore(token: string, id: string) {
    const response = await request(token, '/auth/work-context', 'PUT', { mode: 'STORE', storeId: id });
    expect(response.statusCode, response.body).toBe(200);
  }

  function readRemarkState(id: string) {
    return prisma!.withTenant(companyId, (tx) => tx.financeFlowRecord.findUniqueOrThrow({
      where: { id }, select: { remark: true, remarkTemplate: true, remarkTenantName: true, version: true },
    }));
  }

  async function createUser(role: Role, password: string) {
    const username = `test-${tag}-${role}@example.invalid`;
    const displayName = `${label}-${role}`;
    const user = await prisma!.runtime.userAccount.create({
      data: {
        username, realName: displayName, passwordHash: hashPassword(password),
        phoneEncrypted: 'test-fixture', phoneHash: randomUUID().replaceAll('-', '').repeat(2), phoneMasked: '00000000000',
      },
    });
    userIds.push(user.id);
    const memberId = await prisma!.withTenant(companyId, async (tx) => {
      const corePermissions = buildDefaultPositionCorePermissions(true);
      corePermissions.JOINT.tenantFields.tenantName = role !== 'roomSalesman';
      const permissions = await tx.platformPermissionCatalog.findMany({
        where: { authCode: { in: role === 'visible' ? [...authCodes, AUTH_CODES.FINANCE_FLOW_REVERSE] : authCodes } },
      });
      const position = await tx.positionRole.create({
        data: {
          companyId, roleCode: displayName, roleName: displayName, dataRange: 'COMPANY',
          corePermissions: corePermissions as unknown as Prisma.InputJsonValue,
          fieldMaskingConfig: {
            viewTenantsName: role !== 'hidden', viewLeasePrice: role !== 'amountHidden', viewHouseJoePrice: role === 'visible',
            viewTenantsDepositMoney: role === 'amountVisible' || role === 'amountHidden',
          },
        },
      });
      await tx.positionPermission.createMany({
        data: permissions.map(({ id, authCode }) => ({ companyId, positionId: position.id, permissionId: id, authCode })),
      });
      return (await tx.companyMember.create({
        data: { companyId, storeId, positionId: position.id, userId: user.id, userNumber: `${tag}-${role}`, displayName },
      })).id;
    });
    const login = await request('', '/auth/login', 'POST', { account: username, password, companyId });
    expect(login.statusCode, role).toBe(200);
    users.set(role, { token: login.json().data.tokens.accessToken as string, memberId });
  }

  function addBill(
    tx: TenantTxClient,
    room: 'own' | 'other',
    suffix: string,
    sourceType: 'CONTRACT_CYCLE' | 'MANUAL_ENTRY' | 'CHECKOUT_SETTLEMENT',
    tradeDate: Date,
    extra: { deletedAt?: Date; tradeDirection?: 'PAYABLE'; realAmount?: string } = {},
  ) {
    const id = randomUUID();
    billIds.push(id);
    return tx.financeBill.create({
      data: {
        id, companyId, storeId, housingId, roomId: roomIds[room], contractId: contractIds[room],
        billCode: `${label}-${suffix}`, sourceType, tradeDirection: 'RECEIVABLE',
        salesmanMemberId: users.get(room === 'own' ? 'visible' : 'roomSalesman')!.memberId,
        counterpartyType: 'TENANT', counterpartyName: tenantName(room),
        propertyAddressSnapshot: address, houseCodeSnapshot: `${label}-${suffix}`,
        tradeDate, receivableAmount: '80.00', debtAmount: extra.realAmount ? '60.00' : '80.00',
        billStatus: extra.deletedAt ? 'CANCELLED' : extra.realAmount ? 'PARTIAL' : 'PENDING',
        ...extra,
      },
    });
  }

  async function addFlow(tx: TenantTxClient, bill: Awaited<ReturnType<typeof addBill>>, paymentMethodCode: string) {
    const id = randomUUID();
    flowIds.push(id);
    const subject = await tx.feeSubject.findFirstOrThrow({ where: { tradeDirection: 'RECEIVABLE', subjectCode: 'rent' } });
    const item = await tx.financeBillItem.create({
      data: {
        companyId, billId: bill.id, billItemCode: bill.billCode, feeSubjectId: subject.id,
        level1Code: subject.groupCode, level2Code: subject.subjectCode, tradeDirection: 'RECEIVABLE',
        itemTradeDate: bill.tradeDate, amount: '80.00', realAmount: '20.00', costBearingParty: 'TENANT',
      },
    });
    return tx.financeFlowRecord.create({
      data: {
        id, companyId, storeId, serialNumber: bill.billCode, paymentMethodCode, tradeDirection: 'RECEIVABLE',
        tradeAmount: '20.00', transactionAt: new Date('2099-01-01T00:00:00Z'),
        remark: `【应收账单】2099-01-01收取${bill.counterpartyName}20.00元,`,
        remarkTenantName: bill.counterpartyName, remarkTemplate: '【应收账单】2099-01-01收取%n20.00元,',
        allocations: { create: { companyId, billId: bill.id, billItemId: item.id, allocatedAmount: '20.00' } },
      },
    });
  }

  function addAlert(
    tx: TenantTxClient, bill: BillRef, alertType: 'BILL_AMOUNT_MODIFIED' | 'BILL_DELETED',
    targetRole: Role = alertType === 'BILL_DELETED' ? 'hidden' : 'visible',
    amountInvolved: '80.00' | null = null,
  ) {
    const note = `${label} ${bill.counterpartyName} / ${bill.counterpartyName.toUpperCase()}，核对 ¥53.25`;
    const summaryText = alertType === 'BILL_DELETED'
      ? `高敏操作：账单 ${bill.billCode} (${bill.counterpartyName} ¥80.00) 已被删除作废，原因：${note}`
      : `账单 ${bill.billCode} (${bill.counterpartyName}) 应收金额由 ¥60.00 修改为 ¥80.00，备注：${note}`;
    return tx.auditTodoAlert.create({
      data: {
        companyId, entityType: 'FinanceBill', entityId: bill.id, alertType, summaryText, amountInvolved,
        targetMemberId: users.get(targetRole)!.memberId,
      },
    });
  }

  beforeAll(async () => {
    const password = process.env.E2E_SEED_PASSWORD;
    if (!password) throw new Error('E2E_SEED_PASSWORD 未设置');
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter({ logger: false }), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get<TenantPrismaService>(TenantPrismaService);
    for (const role of roles) await createUser(role, password);

    const toDate = (offset: number) => new Date(new Date(Date.now() + (offset * 24 + 8) * 3_600_000).toISOString().slice(0, 10));
    await prisma.withTenant(companyId, async (tx) => {
      const rule = await tx.businessRuleConfig.findFirstOrThrow({
        where: { ruleDomain: 'CRM_PROTECT', ruleKey: 'RBAC_CORE_FIELDS_CONFIG' },
      });
      const companyCore = normalizeCoreField3BizMatrix(rule.rulePayload, 'ALL_TRUE');
      companyCore.JOINT.tenantFields.tenantName = true;
      companyCore.JOINT.tenantFields.leasePrice = true;
      companyCore.JOINT.tenantFields.tenantDeposit = true;
      companyCore.WHOLE.tenantFields.tenantName = true;
      companyCore.CENTRALIZED.tenantFields.tenantName = true;
      companyCore.JOINT.salesmanSelfBypass = true;
      await tx.businessRuleConfig.update({
        where: { id: rule.id }, data: { rulePayload: companyCore as unknown as Prisma.InputJsonValue },
      });
      previousCompanyCore = { id: rule.id, rulePayload: rule.rulePayload as Prisma.InputJsonValue, updatedAt: rule.updatedAt };

      await tx.storeFront.create({
        data: { id: ledgerStoreId, companyId, cityId: DEMO_IDS.cityShanghai, storeCode: label, storeName: label },
      });
      await tx.housing.create({
        data: {
          id: housingId, companyId, storeId, communityId: DEMO_IDS.communityAlpha1,
          businessType: 'JOINT', houseCode: label, doorNumber: label,
        },
      });
      for (const room of ['own', 'other'] as const) {
        const name = tenantName(room);
        await tx.room.create({
          data: {
            id: roomIds[room], companyId, storeId, housingId, businessType: 'JOINT',
            houseCode: `${label}-${room}`, roomNumber: `${label}-${room}`, pricingAmount: '800.00',
            salesmanMemberId: users.get(room === 'own' ? 'roomSalesman' : 'visible')!.memberId,
          },
        });
        await tx.contractTreaty.create({
          data: {
            id: contractIds[room], contractNo: `${label}-${room}`, companyId, storeId, housingId, roomId: roomIds[room],
            rentType: 'TENANT_RECEIVABLE', businessType: 'JOINT', contractType: 'PAPER_ARCHIVE',
            contractStatus: 'CHECKING_OUT', signStatus: 'SIGNED', contractStart: toDate(-120), contractEnd: toDate(-2),
            rentPrice: '800.00', propertyAddressSnapshot: address, houseCodeSnapshot: label,
            counterpartyNameSnapshot: name, counterpartyPhoneEncrypted: 'test-fixture',
            counterpartyPhoneHash: '0'.repeat(64), counterpartyPhoneMasked: '00000000000',
          },
        });
        await tx.approvalInstance.create({
          data: {
            id: approvalIds[room], companyId, storeId, approvalNo: `${label}-${room}`, bizScene: 'TENANT_CHECKOUT',
            bizEntityType: 'ContractTreaty', bizEntityId: contractIds[room], applicantMemberId: users.get('visible')!.memberId,
            requiredAuthCode: AUTH_CODES.APPROVAL_BUSINESS_DECIDE,
            payloadSnapshot: {
              counterpartyName: name, refundAccountName: room === 'other' ? name.toUpperCase() : name,
              legacyTenantBillLineKeys: label, netRefundOrCollect: '80.00',
            },
          },
        });
      }
      const cycleBill = await addBill(tx, 'other', 'cycle', 'CONTRACT_CYCLE', toDate(-1), { realAmount: '20.00' });
      const manualBill = await addBill(tx, 'own', 'manual', 'MANUAL_ENTRY', toDate(-1), { realAmount: '20.00' });
      cycle = cycleBill;
      manual = manualBill;
      futureCycle = await addBill(tx, 'other', 'future-cycle', 'CONTRACT_CYCLE', toDate(1));
      futureManual = await addBill(tx, 'own', 'future-manual', 'MANUAL_ENTRY', toDate(1));
      settlement = await addBill(tx, 'other', 'checkout', 'CHECKOUT_SETTLEMENT', toDate(-1), { tradeDirection: 'PAYABLE' });
      removed = await addBill(tx, 'own', 'removed', 'MANUAL_ENTRY', toDate(-1), { deletedAt: new Date() });
      wechatFlow = await addFlow(tx, cycleBill, 'wechat_online');
      cashFlow = await addFlow(tx, manualBill, 'cash');
      priceAlert = await addAlert(tx, cycle, 'BILL_AMOUNT_MODIFIED');
      priceAlertForHidden = await addAlert(tx, cycle, 'BILL_AMOUNT_MODIFIED', 'hidden');
      deleteAlert = await addAlert(tx, removed, 'BILL_DELETED');
    });
  });

  afterAll(async () => {
    try {
      if (!prisma) return;
      await prisma.withTenant(companyId, async (tx) => {
        if (previousCompanyCore) {
          const { id, ...data } = previousCompanyCore;
          await tx.businessRuleConfig.update({ where: { id }, data });
        }
        await tx.auditTodoAlert.deleteMany({ where: { entityType: 'FinanceBill', entityId: { in: billIds } } });
        await tx.auditTodoAlert.deleteMany({ where: { entityType: 'FinanceFlowRecord', entityId: { in: flowIds } } });
        await tx.financeFlowRecord.deleteMany({ where: { id: { in: flowIds } } });
        await tx.financeBillItem.deleteMany({ where: { billId: { in: billIds } } });
        await tx.financeBill.deleteMany({ where: { id: { in: billIds } } });
        await tx.approvalInstance.deleteMany({ where: { id: { in: Object.values(approvalIds) } } });
        await tx.contractTreaty.deleteMany({ where: { id: { in: Object.values(contractIds) } } });
        await tx.room.deleteMany({ where: { id: { in: Object.values(roomIds) } } });
        await tx.housing.deleteMany({ where: { id: housingId } });
        await tx.storeFront.deleteMany({ where: { id: { in: [ledgerStoreId, reversalStoreId] } } });
        await tx.companyMember.deleteMany({ where: { userId: { in: userIds } } });
        await tx.positionRole.deleteMany({ where: { roleCode: { in: [...roles, ...amountRoles].map((role) => `${label}-${role}`) } } });
      });
      await prisma.runtime.userAccount.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await app?.close();
    }
  });

  function visibleName(role: (typeof roles)[number], bill: BillRef) {
    const name = bill.counterpartyName;
    return role === 'visible' || (role === 'roomSalesman' && name.endsWith('-own')) ? name : maskPersonName(name);
  }

  function expectNames(items: NamedRow[], role: (typeof roles)[number], ...bills: BillRef[]) {
    for (const bill of bills) {
      expect(items.find(({ id }) => id === bill.id), bill.billCode).toMatchObject({
        counterpartyName: visibleName(role, bill),
      });
    }
  }

  it.each(roles)('工作台到期、逾期、未来收支与两类待办（%s）', async (role) => {
    const { token } = users.get(role)!;
    const overview = await read(token, '/workbench/overview?role=finance');
    const lists = overview.financeAnalytics.reminderLists;
    expectNames(lists.dueRecv, role, cycle, manual);
    expectNames(lists.overdueTenant, role, cycle, manual);
    expectNames(lists.futureRecv, role, futureCycle, futureManual);
    expectNames(lists.duePay, role, settlement);
    expectNames(lists.expiredTenant, role, { ...cycle, id: contractIds.other }, { ...manual, id: contractIds.own });
    const todos = [...overview.todos.unread, ...overview.todos.read];
    for (const [alert, bill] of [[priceAlert, cycle], [priceAlertForHidden, cycle], [deleteAlert, removed]] as const) {
      const name = visibleName(role, bill);
      const expectedTitle = name === bill.counterpartyName
        ? alert.summaryText
        : alert.summaryText.replaceAll(bill.counterpartyName, name).replaceAll(bill.counterpartyName.toUpperCase(), name);
      expect(todos.find(({ id }) => id === alert.id)).toMatchObject({ title: expectedTitle });
      if (alert.targetMemberId === users.get(role)!.memberId) {
        const alerts = await read(token, '/audit-alerts');
        expect(alerts.find(({ id }: { id: string }) => id === alert.id)).toMatchObject({ summaryText: expectedTitle });
        const acknowledged = await read(token, `/audit-alerts/${alert.id}/acknowledge`, 'POST');
        expect(acknowledged).toMatchObject({ isAcknowledged: true, summaryText: expectedTitle });
      }
    }
  });

  it.each(roles)('微信／全部渠道，供表格与 CSV 共用的列表和全名搜索（%s）', async (role) => {
    const { token } = users.get(role)!;
    for (const [channel, flow, bill] of [['WECHAT', wechatFlow, cycle], ['ALL', cashFlow, manual], ['ALL', wechatFlow, cycle]] as const) {
      const path = `/wechat/payments?channel=${channel}`;
      const items = (await read(token, `${path}&keyword=${encodeURIComponent(flow.serialNumber)}`)).items;
      expectNames(items, role, { ...bill, id: flow.id });
      const byName = (await read(token, `${path}&keyword=${encodeURIComponent(bill.counterpartyName)}`)).items;
      expect(byName.some(({ id }: NamedRow) => id === flow.id)).toBe(visibleName(role, bill) === bill.counterpartyName);
    }
    const financeFlows = await read(token, `/finance/flows?keyword=${encodeURIComponent(wechatFlow.serialNumber)}`);
    expect(financeFlows.find(({ id }: NamedRow) => id === wechatFlow.id)).toMatchObject({
      counterpartyName: visibleName(role, cycle),
      remark: wechatFlow.remark!.replace(cycle.counterpartyName, visibleName(role, cycle)),
    });
    const financeByName = await read(token, `/finance/flows?keyword=${encodeURIComponent(cycle.counterpartyName)}`);
    expect(financeByName.some(({ id }: NamedRow) => id === wechatFlow.id)).toBe(visibleName(role, cycle) === cycle.counterpartyName);
    const financeCashByName = await read(token, `/finance/flows?keyword=${encodeURIComponent(manual.counterpartyName)}`);
    expect(financeCashByName.some(({ id }: NamedRow) => id === cashFlow.id)).toBe(visibleName(role, manual) === manual.counterpartyName);
    const summary = await read(token, `/finance/flows/summary?keyword=${encodeURIComponent(cycle.counterpartyName)}`);
    expect(summary.totalCount).toBe(visibleName(role, cycle) === cycle.counterpartyName ? 1 : 0);
  });

  it.each(roles)('欠款明细及 Excel 搜索、旧欠款列表及 Excel（%s）', async (role) => {
    const { token } = users.get(role)!;
    const filters = '?category=OTHER_TO_US&repaymentFilter=UNPAID';
    const path = '/finance/arrears-records';
    const byAddress = `${filters}&keyword=${encodeURIComponent(address)}`;
    expectNames((await read(token, path + byAddress)).items, role, cycle, manual);
    expectNames((await read(token, '/finance/arrears')).items, role, cycle, manual, settlement);
    const rows = await exportRows(token, `${path}/export${byAddress}`);
    const legacyRows = await exportRows(token, '/finance/arrears/export?counterpartyType=TENANT');
    for (const bill of [cycle, manual]) {
      const fullName = bill.counterpartyName;
      const expectedName = visibleName(role, bill);
      const byName = `${filters}&keyword=${encodeURIComponent(fullName)}`;
      const searched = (await read(token, path + byName)).items;
      const searchExport = await exportRows(token, `${path}/export${byName}`);
      expect(searched.some(({ id }: NamedRow) => id === bill.id)).toBe(expectedName === fullName);
      expect(searchExport.map((row) => row['姓名'])).toEqual(expectedName === fullName ? [fullName, fullName] : []);
      expect(rows.find((row) => row['房源编号'] === bill.billCode)?.['姓名']).toBe(expectedName);
      expect(legacyRows.find((row) => row['账单编号'] === bill.billCode)?.['欠款人姓名']).toBe(expectedName);
    }
  });

  it.each(roles)('经典分屏、房东详情共用账单、房间详情及财务主路径（%s）', async (role) => {
    const { token } = users.get(role)!;
    const bundle = await read(token, `/housings/${housingId}/classic-bundle`);
    expectNames(bundle.tenantBills, role, cycle, manual);
    expectNames(bundle.landlordBills, role, settlement);
    expectNames(bundle.arrearsBills, role, cycle, manual, settlement);
    expectNames(bundle.otherPlans, role, manual, settlement);
    const profile = await read(token, `/rooms/${roomIds.other}/profile`);
    expectNames(profile.arrearsBills, role, cycle, settlement);
    expectNames(profile.financeFlows, role, { ...cycle, id: wechatFlow.id });
    for (const bill of [cycle, manual, settlement]) {
      const byName = await read(token, `/finance/bills?keyword=${encodeURIComponent(bill.counterpartyName)}`);
      expect(byName.some(({ id }: NamedRow) => id === bill.id)).toBe(visibleName(role, bill) === bill.counterpartyName);
      expect(await read(token, `/finance/bills/${bill.id}`)).toMatchObject({ counterpartyName: visibleName(role, bill) });
    }
    const byCode = await exportRows(token, `/finance/bills/export?keyword=${encodeURIComponent(settlement.billCode)}`);
    expect(byCode.find((row) => row['账单编号'] === settlement.billCode)?.['收付款人']).toBe(visibleName(role, settlement));
  });

  it.each(roles)('租客退房审批列表及详情的快照（%s）', async (role) => {
    const { token } = users.get(role)!;
    const approvals = await read(token, '/approvals?bizScene=TENANT_CHECKOUT&pageSize=100');
    for (const [id, bill] of [[approvalIds.other, cycle], [approvalIds.own, manual]] as const) {
      const detail = await read(token, `/approvals/${id}`);
      const name = visibleName(role, bill);
      const projection = {
        payloadSnapshot: {
          counterpartyName: name,
          refundAccountName: id === approvalIds.other && name === bill.counterpartyName ? name.toUpperCase() : name,
          netRefundOrCollect: '80.00',
        },
      };
      expect(approvals.find((row: { id: string }) => row.id === id)).toMatchObject(projection);
      expect(detail).toMatchObject(projection);
      expect(detail.payloadSnapshot).not.toHaveProperty('legacyTenantBillLineKeys');
    }
  });

  it('#292 微信退房／转租申请列表按读取员工及申请房间投影两列姓名', async () => {
    const requests = (['own', 'other'] as const).map((room) => ({
      id: randomUUID(), companyId, contractId: contractIds[room], roomId: roomIds[room],
      requestType: room === 'own' ? 'CHECKOUT' : 'SUBLEASE', expectedDate: new Date('2099-01-02'),
      refundAccountName: room === 'own' ? tenantName(room) : tenantName(room).toUpperCase(),
    }));
    await prisma!.withTenant(companyId, (tx) => tx.checkoutSubleaseRequest.createMany({ data: requests }));
    try {
      for (const role of roles) {
        const rows: { id: string; tenantName: string; refundAccountName: string | null }[] =
          await read(users.get(role)!.token, '/wechat/checkout-requests');
        for (const request of requests) {
          const ownRoom = request.roomId === roomIds.own;
          const name = tenantName(ownRoom ? 'own' : 'other');
          const visible = role === 'visible' || (role === 'roomSalesman' && ownRoom);
          const row = rows.find(({ id }) => id === request.id);
          expect(row?.tenantName, role).toBe(visible ? name : maskPersonName(name));
          expect(row?.refundAccountName, role).toBe(visible ? request.refundAccountName : maskPersonName(name));
          expect(JSON.stringify(rows).toLowerCase().includes(name.toLowerCase()), role).toBe(visible);
        }
      }
    } finally {
      await prisma!.withTenant(companyId, (tx) => tx.checkoutSubleaseRequest.deleteMany({
        where: { id: { in: requests.map(({ id }) => id) } },
      }));
    }
  });

  it('权限投影后账单、历史告警及审批快照仍保存真名', async () => {
    const stored = await prisma!.withTenant(companyId, async (tx) => ({
      bill: await tx.financeBill.findUniqueOrThrow({ where: { id: cycle.id } }),
      alert: await tx.auditTodoAlert.findUniqueOrThrow({ where: { id: priceAlert.id } }),
      approval: await tx.approvalInstance.findUniqueOrThrow({ where: { id: approvalIds.other } }),
    }));
    expect(stored.bill.counterpartyName).toBe(cycle.counterpartyName);
    expect(stored.alert.summaryText).toBe(priceAlert.summaryText);
    expect(stored.approval.payloadSnapshot).toMatchObject({
      counterpartyName: cycle.counterpartyName, refundAccountName: cycle.counterpartyName.toUpperCase(),
      legacyTenantBillLineKeys: label,
    });
  });

  async function createLedgerEntry(
    { counterpartyName, businessType, paymentMethodCode, direction = 'RECEIVABLE', entryStoreId }: {
      counterpartyName: string; businessType?: 'WHOLE' | 'JOINT'; paymentMethodCode?: 'online_collect' | 'cash';
      direction?: 'RECEIVABLE' | 'PAYABLE'; entryStoreId?: string;
    },
  ) {
    const settled = Boolean(paymentMethodCode);
    const subject = await prisma!.withTenant(companyId, (tx) => tx.feeSubject.findFirstOrThrow({
      where: { tradeDirection: direction, subjectCode: direction === 'RECEIVABLE' ? 'rent' : 'landlord_rent' },
    }));
    const response = await request(users.get('visible')!.token, '/finance/ledger-entries', 'POST', {
      businessType, counterpartyType: 'TENANT', counterpartyName, propertyAddress: settled ? `${address} 收取` : address,
      storeId: entryStoreId ?? (settled ? ledgerStoreId : storeId), tradeDate: '2099-01-02',
      settled, generateFlow: settled, paymentMethodCode,
      rows: [{ direction, feeSubjectId: subject.id, receivableAmount: '100.00', realAmount: settled ? '100.00' : '0.00' }],
    });
    expect(response.statusCode, response.body).toBe(201);
    const data = response.json().data as { billIds: string[]; billCodes: string[]; flowIds: string[] };
    billIds.push(...data.billIds);
    flowIds.push(...data.flowIds);
    expect(data.billIds).toHaveLength(1);
    if (settled) expect(data.flowIds).toHaveLength(1);
    return { id: data.billIds[0], billCode: data.billCodes[0], flowId: data.flowIds[0] };
  }

  async function reverseFlow(flowId: string) {
    const { token } = users.get('visible')!;
    const { version } = await readRemarkState(flowId);
    const response = await app!.inject({
      method: 'POST', url: `/api/v1/finance/flows/${flowId}/reverse`,
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': randomUUID() },
      payload: { version, reverseReason: '测试-勿用：抵消原流水' },
    });
    expect(response.statusCode, response.body).toBe(200);
    const reversal = response.json().data;
    flowIds.push(reversal.id);
    expect(reversal.reversedFromFlowId).toBe(flowId);
    expect(reversal.natureCode).toBe('REVERSAL');
    return reversal as { id: string; serialNumber: string };
  }

  it.each(['JOINT', 'WHOLE', undefined] as const)('无房源记账按已存的业务类型（%s）显示和搜索姓名', async (businessType) => {
    const name = `${label} Manual Ledger ${businessType ?? 'unknown'}`;
    const bill = await createLedgerEntry({ counterpartyName: name, businessType });
    const stored = await prisma!.withTenant(companyId, (tx) => tx.financeBill.findUniqueOrThrow({ where: { id: bill.id } }));
    expect(stored).toMatchObject({
      ledgerBusinessType: businessType ?? null, roomId: null, housingId: null, counterpartyName: name,
    });
    for (const role of ['roomSalesman', 'visible'] as const) {
      const { token } = users.get(role)!;
      const canSeeName = role === 'visible' || businessType === 'WHOLE';
      const expectedName = canSeeName ? name : maskPersonName(name);
      const list = await read(token, `/finance/bills?keyword=${encodeURIComponent(bill.billCode)}`);
      expect(list.find(({ id }: NamedRow) => id === bill.id)).toMatchObject({ counterpartyName: expectedName });
      const byName = await read(token, `/finance/bills?keyword=${encodeURIComponent(name)}`);
      expect(byName.some(({ id }: NamedRow) => id === bill.id)).toBe(canSeeName);
      expect(await read(token, `/finance/bills/${bill.id}`)).toMatchObject({ counterpartyName: expectedName });
    }
  });

  const storeFilter = `?storeId=${ledgerStoreId}`;
  const filters = `${storeFilter}&cashierStatus=PENDING&natureCode=NORMAL`;
  const skippedMaskedRow = {
    totalRows: 1, updatedCount: 0, notFoundSerials: [],
    errors: [{ rowNo: 2, message: '备注含脱敏姓名，请在页面上修改或请有权限的同事处理' }],
  };
  const skippedNamePosition = {
    totalRows: 1, updatedCount: 0, notFoundSerials: [],
    errors: [{ rowNo: 2, message: '无法确定原租客姓名的位置，已跳过；请重新导出并保留原姓名位置和展示值' }],
  };

  it('流水账、未出纳和红冲按各自命中行抵消真实冲正，统计与两种导出均按列表搜索可见备注', async () => {
    const visible = users.get('visible')!.token;
    const hidden = users.get('hidden')!.token;
    await prisma!.withTenant(companyId, (tx) => tx.storeFront.create({
      data: { id: reversalStoreId, companyId, cityId: DEMO_IDS.cityShanghai, storeCode: `${label}-rev`, storeName: `${label}-rev` },
    }));
    const check = async (token: string, query: string, ids: string[], incomeTotal: string, expenseTotal: string, balance: string) => {
      const filters = `?storeId=${reversalStoreId}${query}`;
      const rows: { id: string; serialNumber: string }[] = await read(token, `/finance/flows${filters}`);
      expect(rows.map(({ id }) => id).sort()).toEqual([...ids].sort());
      expect(await read(token, `/finance/flows/summary${filters}`)).toEqual({ totalCount: ids.length, incomeTotal, expenseTotal, balance });
      // 每笔记账只有一个分摊，冲正单没有分摊：两种报表均应每笔一行。
      const serials = rows.map(({ serialNumber }) => serialNumber).sort();
      for (const viewMode of ['summary', 'items']) {
        const exported = await exportRows(token, `/finance/flows/export${filters}&viewMode=${viewMode}`);
        expect(exported.map((row) => row['财务流水号']).sort()).toEqual(serials);
      }
    };
    try {
      for (const token of [visible, hidden]) await switchStore(token, reversalStoreId);
      const entry = { businessType: 'JOINT', entryStoreId: reversalStoreId, counterpartyName: '张小明', paymentMethodCode: 'online_collect' } as const;
      const { flowId: income } = await createLedgerEntry(entry);
      const { flowId: expense } = await createLedgerEntry({ ...entry, direction: 'PAYABLE', paymentMethodCode: 'cash' });
      const { flowId: other } = await createLedgerEntry({ ...entry, counterpartyName: '王华' });
      const pending = '&cashierStatus=PENDING&natureCode=NORMAL';
      const reversals = '&natureCode=REVERSAL';
      const keyword = (text: string) => `&keyword=${encodeURIComponent(text)}`;
      const receipt = keyword('收取张**99.70元');
      await check(hidden, pending + receipt, [income], '99.70', '0.00', '99.70');
      const [originalIncome] = await read(visible, `/finance/flows?storeId=${reversalStoreId}${keyword('收取张小明99.70元')}`);
      expect(originalIncome.companyServiceFee).toBe('0.30');
      const [originalExpense] = await read(visible, `/finance/flows?storeId=${reversalStoreId}&tradeDirection=PAYABLE`);
      const credit = await reverseFlow(income);
      const debit = await reverseFlow(expense);
      expect(credit.serialNumber.startsWith(`${originalIncome.serialNumber}-REV-`)).toBe(true);
      for (const view of ['', reversals]) {
        for (const search of [keyword(originalIncome.serialNumber), receipt]) {
          await check(hidden, view + search, [income, credit.id], '0.00', '0.00', '0.00');
        }
        await check(visible, view + keyword('收取张小明99.70元'), [income, credit.id], '0.00', '0.00', '0.00');
        await check(hidden, view + keyword('张小明'), [], '0.00', '0.00', '0.00');
        await check(visible, view + keyword(originalExpense.serialNumber), [expense, debit.id], '0.00', '0.00', '0.00');
      }
      await check(hidden, pending + receipt, [], '0.00', '0.00', '0.00');
      await check(visible, pending, [other], '99.70', '0.00', '99.70');
      await check(visible, reversals, [income, credit.id, expense, debit.id], '0.00', '0.00', '0.00');
      await check(visible, '', [income, credit.id, expense, debit.id, other], '99.70', '0.00', '99.70');
      await check(visible, keyword(debit.serialNumber), [debit.id], '0.00', '-100.00', '100.00');
      await check(hidden, keyword(debit.serialNumber), [debit.id], '0.00', REDACTED_MONEY, REDACTED_MONEY);
      await check(hidden, receipt + '&endDate=2099-01-01', [credit.id], '-99.70', '0.00', '-99.70');
      await check(visible, '&startDate=2099-01-02&endDate=2099-01-02&paymentMethodCode=cash', [expense], '0.00', '100.00', '-100.00');
    } finally {
      for (const token of [visible, hidden]) await switchStore(token, storeId);
    }
  });

  async function importRemarkWorkbook(token: string, fileName: string, workbook: XLSX.WorkBook) {
    const imported = await request(token, '/finance/flows/import-remarks', 'POST', {
      fileName, dataBase64: XLSX.write(workbook, { type: 'base64', bookType: 'xlsx' }),
    });
    expect(imported.statusCode, imported.body).toBe(200);
    return imported;
  }

  async function importRemarkTemplate(token: string, serialNumber: string, remark: string) {
    const template = await request(token, '/finance/flows/remark-template');
    expect(template.statusCode).toBe(200);
    const workbook = XLSX.read(template.rawPayload, { type: 'buffer' });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const [headers] = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1 });
    expect(headers).toEqual(['财务流水号', '备注']);
    XLSX.utils.sheet_add_aoa(sheet, [[serialNumber, remark]], { origin: 'A2' });
    return importRemarkWorkbook(token, '流水备注模板.xlsx', workbook);
  }

  async function importEditedRow(
    token: string, viewMode: string, serialNumber: string, expectedRemark: string, editedRemark: string, importToken = token,
    exportFilters = filters,
  ) {
    const exported = await request(token, `/finance/flows/export${exportFilters}&viewMode=${viewMode}`);
    expect(exported.statusCode).toBe(200);
    const workbook = XLSX.read(exported.rawPayload, { type: 'buffer' });
    const sheetName = workbook.SheetNames[0];
    const [headers, ...rows] = XLSX.utils.sheet_to_json<Array<string | number>>(workbook.Sheets[sheetName], { header: 1 });
    const serialColumn = headers.indexOf('财务流水号');
    const remarkColumn = headers.indexOf('备注');
    const row = rows.find((row) => row[serialColumn] === serialNumber);
    expect(row?.[remarkColumn]).toBe(expectedRemark);
    row![remarkColumn] = editedRemark;
    workbook.Sheets[sheetName] = XLSX.utils.aoa_to_sheet([headers, row!]);
    return importRemarkWorkbook(importToken, `${viewMode}.xlsx`, workbook);
  }

  const oneUpdated = { totalRows: 1, updatedCount: 1, notFoundSerials: [], errors: [] };
  const skippedLongRemark = {
    totalRows: 1, updatedCount: 0, notFoundSerials: [], errors: [{ rowNo: 2, message: '流水备注不能超过255字' }],
  };

  it.each(['summary', 'items', 'template'])('%s 导入普通现金流水：255 字不截断，256 字按行跳过', async (format) => {
    const { token } = users.get('visible')!;
    const { flowId } = await createLedgerEntry({
      entryStoreId: storeId, businessType: 'JOINT', paymentMethodCode: 'cash', counterpartyName: `${label}-${format}`,
    });
    const { serialNumber, version } = await prisma!.withTenant(companyId, (tx) => tx.financeFlowRecord.findUniqueOrThrow({
      where: { id: flowId }, select: { serialNumber: true, version: true },
    }));
    const original = `📌${'账'.repeat(248)}尾款尚未付`;
    const first = await importRemarkTemplate(token, serialNumber, original);
    expect(first.json().data).toEqual(oneUpdated);
    const before = { remark: original, remarkTemplate: null, remarkTenantName: null, version: version + 1 };
    expect(await readRemarkState(flowId)).toEqual(before);

    const edit = (current: string, next: string) => format === 'template'
      ? importRemarkTemplate(token, serialNumber, next)
      : importEditedRow(token, format, serialNumber, current, next, token, `?storeId=${storeId}`);
    const padded = ` ${original}`;
    expect((await edit(original, padded)).json().data).toEqual(oneUpdated);
    const saved = await readRemarkState(flowId);
    expect(saved).toEqual({ ...before, remark: padded, version: before.version + 1 });
    expect(Array.from(saved.remark!).length).toBe(255);
    expect((await edit(padded, `${padded}清`)).json().data).toEqual(skippedLongRemark);
    expect(await readRemarkState(flowId)).toEqual(saved);
  });

  it('有姓名槽的备注超限时按行报错，保留模板、姓名、备注与版本', async () => {
    const { token } = users.get('visible')!;
    const before = await readRemarkState(wechatFlow.id);
    expect(before.remarkTemplate).toBe('【应收账单】2099-01-01收取%n20.00元,');
    const cell = before.remark + '📌'.repeat(256 - Array.from(before.remark!).length);
    const result = await importRemarkTemplate(token, wechatFlow.serialNumber, cell);
    expect(result.json().data).toEqual(skippedLongRemark);
    expect(await readRemarkState(wechatFlow.id)).toEqual(before);
  });

  it('两种报表导回都保留系统备注真名，流水列表和合计按可见备注匹配', async () => {
    const visibleToken = users.get('visible')!.token;
    const hiddenToken = users.get('hidden')!.token;
    const wholeNameToken = users.get('roomSalesman')!.token;
    const tokens = [visibleToken, hiddenToken, wholeNameToken];
    try {
      for (const token of tokens) await switchStore(token, ledgerStoreId);
      const name = '张小明';
      const { flowId } = await createLedgerEntry({ businessType: 'JOINT', counterpartyName: name, paymentMethodCode: 'online_collect' });
      const stored = await prisma!.withTenant(companyId, (tx) => tx.financeFlowRecord.findUniqueOrThrow({ where: { id: flowId } }));
      const feeText = '信息技术服务费（商户）';
      const path = '/finance/flows';
      const search = (keyword: string, query = filters) => `${query}&keyword=${encodeURIComponent(keyword)}`;
      expect(stored.remark).toContain(`收取${name}99.70元,`);
      expect(stored.remark).toContain(feeText);
      expect(stored.remarkTenantName).toBe(name);
      expect(stored.remarkTemplate).toBe(stored.remark!.replace(name, '%n'));
      const displayedRemark = stored.remark!.replace(name, maskPersonName(name));
      const expectedRow = { id: flowId, counterpartyName: maskPersonName(name), tradeAmount: '99.70', remark: displayedRemark };
      for (const [keyword, amounts, income] of [
        ['收取张**99.70元', ['99.70'], '99.70'], [feeText, ['99.70'], '99.70'], [name, [], '0.00'],
      ] as const) {
        const query = search(keyword, storeFilter);
        const rows: { tradeAmount: string }[] = await read(hiddenToken, path + query);
        expect(rows.map((row) => row.tradeAmount)).toEqual(amounts);
        expect(await read(hiddenToken, `${path}/summary${query}`)).toEqual({
          totalCount: rows.length, incomeTotal: income, expenseTotal: '0.00', balance: income,
        });
      }
      expect(await read(hiddenToken, path + search(stored.serialNumber))).toMatchObject([expectedRow]);
      expect(await read(hiddenToken, path + search(feeText))).toMatchObject([expectedRow]);
      expect(await read(hiddenToken, `${path}/summary${search(feeText)}`)).toMatchObject({
        totalCount: 1, incomeTotal: '99.70', expenseTotal: '0.00', balance: '99.70',
      });
      expect(await read(hiddenToken, `${path}${search(feeText)}&page=2&pageSize=1`)).toEqual([]);
      expect(await read(hiddenToken, path + search('收取'))).toMatchObject([expectedRow]);
      expect(await read(hiddenToken, `${path}/summary${search('收取')}`)).toMatchObject({ totalCount: 1, incomeTotal: '99.70' });
      expect(await read(hiddenToken, path + search(name))).toEqual([]);
      expect(await read(hiddenToken, `${path}/summary${search(name)}`)).toMatchObject({ totalCount: 0, incomeTotal: '0.00' });
      expect(await read(wholeNameToken, path + search(feeText))).toMatchObject([expectedRow]);
      expect(await read(wholeNameToken, path + search(name))).toEqual([]);
      expect(await read(wholeNameToken, `${path}/summary${search(name)}`)).toMatchObject({ totalCount: 0, incomeTotal: '0.00' });
      expect(await read(visibleToken, path + search(name))).toMatchObject([{ id: flowId, remark: stored.remark }]);

      for (const viewMode of ['summary', 'items']) {
        const exported = await request(hiddenToken, `${path}/export${filters}&viewMode=${viewMode}`);
        expect(exported.statusCode).toBe(200);
        const workbook = XLSX.read(exported.rawPayload, { type: 'buffer' });
        const rows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]]);
        expect(rows).toMatchObject([{ 财务流水号: stored.serialNumber, 备注: displayedRemark }]);
        expect(JSON.stringify(rows)).not.toContain(name);
        const imported = await request(hiddenToken, `${path}/import-remarks`, 'POST', {
          fileName: `${viewMode}.xlsx`, dataBase64: exported.rawPayload.toString('base64'),
        });
        expect(imported.statusCode, imported.body).toBe(200);
        expect(imported.json().data).toEqual({ totalRows: 1, updatedCount: 0, notFoundSerials: [], errors: [] });
        expect(await read(visibleToken, path + search(stored.serialNumber))).toMatchObject([{ id: flowId, remark: stored.remark }]);
      }
      const saved = await prisma!.withTenant(companyId, (tx) => tx.financeFlowRecord.findUniqueOrThrow({ where: { id: flowId } }));
      expect(saved).toMatchObject({
        remark: stored.remark, version: stored.version, remarkTenantName: name, remarkTemplate: stored.remarkTemplate,
      });

      const editExportedRemark = async (
        token: string, viewMode: string, serialNumber: string, expectedRemark: string, editedRemark: string,
      ) => {
        const imported = await importEditedRow(token, viewMode, serialNumber, expectedRemark, editedRemark);
        expect(imported.json().data).toEqual({ totalRows: 1, updatedCount: 1, notFoundSerials: [], errors: [] });
      };

      const remarkState = () => readRemarkState(flowId);
      const masked = maskPersonName(name);
      for (const viewMode of ['summary', 'items']) {
        const before = await remarkState();
        const displayed = before.remark!.replace(name, masked);
        for (const unsafe of [
          displayed.replace(`收取${masked}99.70元`, `收取99.70元，付款人：${masked}`),
          displayed.replace(masked, `经办人李四（复核人${masked}）`),
        ]) {
          const result = await importEditedRow(hiddenToken, viewMode, stored.serialNumber, displayed, unsafe);
          expect(result.json().data).toEqual(skippedMaskedRow);
          expect(await remarkState()).toEqual(before);
        }

        const [from, to] = viewMode === 'summary' ? ['99.70元,', '99.70元，'] : ['99.70元，', '99.70元,'];
        const delegated = await importEditedRow(hiddenToken, viewMode, stored.serialNumber,
          displayed, displayed.replace(from, to), visibleToken);
        expect(delegated.json().data).toEqual(skippedMaskedRow);
        expect(await remarkState()).toEqual(before);
        await editExportedRemark(visibleToken, viewMode, stored.serialNumber, before.remark!, before.remark!.replace(from, to));
        expect(await remarkState()).toEqual({
          remark: before.remark!.replace(from, to), remarkTemplate: before.remarkTemplate!.replace(from, to),
          remarkTenantName: name, version: before.version + 1,
        });
      }

      const beforeSpacing = await remarkState();
      const padded = beforeSpacing.remark!.replace('99.70元,', ' 99.70　元，') + '　';
      const paddedDisplay = padded.replace(name, masked);
      const paddedImport = await importEditedRow(hiddenToken, 'summary', stored.serialNumber, displayedRemark, paddedDisplay);
      expect(paddedImport.json().data).toEqual(skippedMaskedRow);
      expect(await remarkState()).toEqual(beforeSpacing);
      await editExportedRemark(visibleToken, 'summary', stored.serialNumber, beforeSpacing.remark!, padded);
      const afterSpacing = {
        remark: padded, remarkTemplate: padded.replace(name, '%n'), remarkTenantName: name, version: beforeSpacing.version + 1,
      };
      expect(await remarkState()).toEqual(afterSpacing);
      const unchanged = await importEditedRow(hiddenToken, 'items', stored.serialNumber, paddedDisplay, paddedDisplay);
      expect(unchanged.json().data).toEqual({ totalRows: 1, updatedCount: 0, notFoundSerials: [], errors: [] });
      expect(await remarkState()).toEqual(afterSpacing);
      const restored = await importEditedRow(hiddenToken, 'items', stored.serialNumber, paddedDisplay, displayedRemark);
      expect(restored.json().data).toEqual(skippedMaskedRow);
      expect(await remarkState()).toEqual(afterSpacing);
      await editExportedRemark(visibleToken, 'items', stored.serialNumber, padded, beforeSpacing.remark!);
      expect(await remarkState()).toEqual({ ...beforeSpacing, version: beforeSpacing.version + 2 });

      const checkRestrictedEdit = async (viewMode: string, originalRemark: string) => {
        const exportedRemark = originalRemark.replace(name, maskPersonName(name));
        expect(await read(hiddenToken, path + search(feeText))).toMatchObject([
          { id: flowId, tradeAmount: '99.70', remark: exportedRemark },
        ]);
        // 用户 t435s3530 取舍：即使只在末尾追加「已核对」，改过的含掩码备注也整行跳过。
        const before = await remarkState();
        const restricted = await importEditedRow(hiddenToken, viewMode, stored.serialNumber, exportedRemark, `${exportedRemark}已核对`);
        expect(restricted.json().data).toEqual(skippedMaskedRow);
        expect(await remarkState()).toEqual(before);
        const revisedRemark = `${originalRemark}已核对`;
        await editExportedRemark(visibleToken, viewMode, stored.serialNumber, originalRemark, revisedRemark);
        const storedAfterEdit = await prisma!.withTenant(companyId, (tx) =>
          tx.financeFlowRecord.findUniqueOrThrow({ where: { id: flowId } }));
        expect(storedAfterEdit.remark).toBe(revisedRemark);
        expect(storedAfterEdit.remarkTenantName).toBe(name);
        expect(storedAfterEdit.remarkTemplate).toBe(revisedRemark.replace(name, '%n'));
        expect(storedAfterEdit.version).toBe(before.version + 1);
        expect(await read(visibleToken, path + search(stored.serialNumber))).toMatchObject([{ id: flowId, remark: revisedRemark }]);
        const editedRow = { ...expectedRow, remark: revisedRemark.replace(name, maskPersonName(name)) };
        expect(await read(hiddenToken, path + search(stored.serialNumber))).toMatchObject([editedRow]);
        for (const query of [filters, storeFilter]) {
          expect(await read(hiddenToken, path + search(feeText, query))).toMatchObject([editedRow]);
          expect(await read(hiddenToken, `${path}/summary${search(feeText, query)}`)).toMatchObject({
            totalCount: 1, incomeTotal: '99.70', expenseTotal: '0.00', balance: '99.70',
          });
          expect(await read(hiddenToken, path + search(name, query))).toEqual([]);
          expect(await read(hiddenToken, `${path}/summary${search(name, query)}`)).toMatchObject({ totalCount: 0, incomeTotal: '0.00' });
        }
        return revisedRemark;
      };

      let revisedRemark = stored.remark!;
      for (const viewMode of ['summary', 'items']) {
        revisedRemark = await checkRestrictedEdit(viewMode, revisedRemark);
      }

      const localizedRemark = revisedRemark.replace('99.70元,', '99.70元，');
      expect(localizedRemark).toContain(`收取${name}99.70元，`);
      await editExportedRemark(visibleToken, 'summary', stored.serialNumber, revisedRemark, localizedRemark);
      revisedRemark = localizedRemark;
      for (const viewMode of ['summary', 'items']) {
        revisedRemark = await checkRestrictedEdit(viewMode, revisedRemark);
      }

      let previousAmount = '99.70元，';
      for (const [index, amount] of [' 99.70元，', '　99.70 元 ', '99.70　元　', '99.70元'].entries()) {
        const edited = revisedRemark.replace(previousAmount, amount);
        expect(edited).toContain(`收取${name}${amount}1:`);
        await editExportedRemark(visibleToken, 'summary', stored.serialNumber, revisedRemark, edited);
        revisedRemark = await checkRestrictedEdit(index % 2 ? 'items' : 'summary', edited);
        previousAmount = amount;
      }
      // 老板 t453s3648 方案：即使拆成两次编辑也不能改写姓名前的文字段。
      const rewritten = `到账\u3000${name}\u300099.70 元 / ${feeText}`;
      const beforeRewrite = await remarkState();
      const unanchored = await importEditedRow(visibleToken, 'items', stored.serialNumber, revisedRemark, rewritten);
      expect(unanchored.json().data).toEqual(skippedNamePosition);
      expect(await remarkState()).toEqual(beforeRewrite);
      const newLead = `到账\u3000${revisedRemark.slice(revisedRemark.indexOf(name))}`;
      const changedLead = await importEditedRow(visibleToken, 'items', stored.serialNumber, revisedRemark, newLead);
      expect(changedLead.json().data).toEqual(skippedNamePosition);
      expect(await remarkState()).toEqual(beforeRewrite);
      const newTail = revisedRemark.slice(0, revisedRemark.indexOf(name)) + rewritten.slice(rewritten.indexOf(name));
      await editExportedRemark(visibleToken, 'items', stored.serialNumber, revisedRemark, newTail);
      revisedRemark = newTail;
      for (const viewMode of ['summary', 'items']) {
        revisedRemark = await checkRestrictedEdit(viewMode, revisedRemark);
      }

      const confirmName = `${label} Confirmed Ledger Name`;
      const { flowId: confirmedId } = await createLedgerEntry({ businessType: 'JOINT', counterpartyName: confirmName, paymentMethodCode: 'online_collect' });
      const confirmed = await prisma!.withTenant(companyId, (tx) =>
        tx.financeFlowRecord.findUniqueOrThrow({ where: { id: confirmedId } }));
      const confirmation = `${confirmName}已确认 / ${confirmName.toUpperCase()}`;
      const confirmedBefore = await readRemarkState(confirmedId);
      const confirmedDisplay = confirmed.remark!.replace(confirmName, maskPersonName(confirmName));
      const restricted = await importEditedRow(hiddenToken, 'summary', confirmed.serialNumber, confirmedDisplay, confirmedDisplay + confirmation);
      expect(restricted.json().data).toEqual(skippedMaskedRow);
      expect(await readRemarkState(confirmedId)).toEqual(confirmedBefore);
      await editExportedRemark(visibleToken, 'summary', confirmed.serialNumber, confirmed.remark!, confirmed.remark + confirmation);
      expect(await read(visibleToken, path + search(confirmName))).toMatchObject([
        { id: confirmedId, remark: confirmed.remark + confirmation },
      ]);
      expect(await read(hiddenToken, path + search(confirmed.serialNumber))).toMatchObject([{ id: confirmedId, tradeAmount: '99.70' }]);
      expect(await read(hiddenToken, path + search(confirmName, storeFilter))).toEqual([]);
      expect(await read(hiddenToken, path + search(confirmName))).toEqual([]);
      expect(await read(hiddenToken, `${path}/summary${search(confirmName)}`)).toMatchObject({
        totalCount: 0, incomeTotal: '0.00', expenseTotal: '0.00', balance: '0.00',
      });
      for (const viewMode of ['summary', 'items']) {
        const exported = await request(hiddenToken, `${path}/export${filters}&viewMode=${viewMode}`);
        expect(exported.statusCode).toBe(200);
        const wb = XLSX.read(exported.rawPayload);
        const rows = XLSX.utils.sheet_to_json<Record<string, string>>(wb.Sheets[wb.SheetNames[0]]);
        const row = rows.find((r) => r.财务流水号 === confirmed.serialNumber);
        expect(row?.备注).toBe(confirmed.remark!.replace(confirmName, maskPersonName(confirmName)) +
          `${maskPersonName(confirmName)}已确认 / ${maskPersonName(confirmName)}`);
        expect(JSON.stringify(row).toLowerCase()).not.toContain(confirmName.toLowerCase());
        const imported = await request(hiddenToken, `${path}/import-remarks`, 'POST', {
          fileName: `${viewMode}.xlsx`, dataBase64: exported.rawPayload.toString('base64'),
        });
        expect(imported.statusCode, imported.body).toBe(200);
        expect(imported.json().data).toEqual({
          totalRows: 2, updatedCount: 0, notFoundSerials: [], errors: [],
        });
        const saved = await prisma!.withTenant(companyId, (tx) =>
          tx.financeFlowRecord.findUniqueOrThrow({ where: { id: confirmedId } }));
        expect(saved).toMatchObject({
          remark: confirmed.remark + confirmation, remarkTemplate: confirmed.remarkTemplate + confirmation,
          remarkTenantName: confirmName, version: confirmed.version + 1,
        });
      }

      // 冲正页按原单的可见备注命中整对，备注和分摊仍只保存在原单。
      const reversalFilters = `${storeFilter}&natureCode=REVERSAL`;
      const firstReversal = await reverseFlow(flowId);
      expect(await read(hiddenToken, path + search(feeText, reversalFilters))).toMatchObject([
        { id: flowId, tradeAmount: '99.70', remark: revisedRemark.replace(name, maskPersonName(name)) },
        { id: firstReversal.id, tradeAmount: '99.70', remark: null },
      ]);
      expect(await read(hiddenToken, `${path}/summary${search(feeText, reversalFilters)}`)).toEqual({
        totalCount: 2, incomeTotal: '0.00', expenseTotal: '0.00', balance: '0.00',
      });
      expect(await read(hiddenToken, path + search(name, reversalFilters))).toEqual([]);
      expect(await read(hiddenToken, `${path}/summary${search(name, reversalFilters)}`)).toMatchObject({ totalCount: 0, incomeTotal: '0.00' });
      const secondReversal = await reverseFlow(confirmedId);
      const reversedRows = await read(hiddenToken, path + search(feeText, reversalFilters));
      expect(reversedRows).toHaveLength(4);
      expect(reversedRows).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: flowId, tradeAmount: '99.70', remark: revisedRemark.replace(name, maskPersonName(name)) }),
        expect.objectContaining({ id: confirmedId, tradeAmount: '99.70' }),
        expect.objectContaining({ id: firstReversal.id, tradeAmount: '99.70', remark: null }),
        expect.objectContaining({ id: secondReversal.id, tradeAmount: '99.70', remark: null }),
      ]));
      expect(await read(hiddenToken, `${path}/summary${search(feeText, reversalFilters)}`)).toEqual({
        totalCount: 4, incomeTotal: '0.00', expenseTotal: '0.00', balance: '0.00',
      });
      expect(await read(hiddenToken, path + search(confirmName, reversalFilters))).toEqual([]);
      expect(await read(hiddenToken, `${path}/summary${search(confirmName, reversalFilters)}`)).toMatchObject({
        totalCount: 0, incomeTotal: '0.00', expenseTotal: '0.00', balance: '0.00',
      });
    } finally {
      for (const token of tokens) await switchStore(token, storeId);
    }
  });

  it('线上收款的汇总和明细改动含掩码的备注，自导和代导均报告行号并保留原记录', async () => {
    const hidden = users.get('hidden')!.token;
    const visible = users.get('visible')!.token;
    try {
      for (const token of [hidden, visible]) await switchStore(token, ledgerStoreId);
      const { flowId } = await createLedgerEntry({ businessType: 'JOINT', counterpartyName: '张小明', paymentMethodCode: 'online_collect' });
      const before = await readRemarkState(flowId);
      const fees = '99.70元,1:【房租】100.00元;2:【信息技术服务费（商户）】-0.30元;';
      expect(before.remarkTenantName).toBe('张小明');
      expect(before.remark).toBe(`【应收账单】2099-01-02收取张小明${fees}`);
      expect(before.remarkTemplate).toBe(before.remark!.replace('张小明', '%n'));
      const displayed = before.remark!.replace('张小明', '张**');
      const { serialNumber } = await prisma!.withTenant(companyId, (tx) => tx.financeFlowRecord.findUniqueOrThrow({
        where: { id: flowId }, select: { serialNumber: true },
      }));
      for (const viewMode of ['summary', 'items']) {
        for (const people of ['付款人：李四；复核人：张**', '付款人：张**；复核人：张**', '付款人：张**；经办人：张**；复核人：张**']) {
          const cell = displayed.replace('收取张**', `${people}\n`);
          for (const token of [hidden, visible]) {
            const result = await importEditedRow(hidden, viewMode, serialNumber, displayed, cell, token);
            expect(result.json().data).toEqual(skippedMaskedRow);
            expect(await readRemarkState(flowId)).toEqual(before);
          }
        }
      }
      const li = await createLedgerEntry({ businessType: 'JOINT', counterpartyName: '李明', paymentMethodCode: 'online_collect' });
      const saved = await readRemarkState(li.flowId);
      const liSerial = (await read(visible, `/finance/flows${filters}&keyword=${encodeURIComponent('李明')}`))[0].serialNumber;
      const maskedRemark = saved.remark!.replace('李明', '李*');
      const reviewer = '；复核人：李明华';
      const delegated = await importEditedRow(hidden, 'summary', liSerial, maskedRemark, maskedRemark + reviewer, visible);
      expect(delegated.json().data).toEqual(skippedMaskedRow);
      expect(await readRemarkState(li.flowId)).toEqual(saved);
      const unmasked = await importEditedRow(visible, 'summary', liSerial, saved.remark!, saved.remark + reviewer);
      expect(unmasked.json().data).toEqual({ totalRows: 1, updatedCount: 1, notFoundSerials: [], errors: [] });
      expect(await readRemarkState(li.flowId)).toEqual({
        remark: saved.remark + reviewer, remarkTemplate: saved.remarkTemplate + reviewer,
        remarkTenantName: '李明', version: saved.version + 1,
      });
      const correctedReviewer = '；复核人：王华';
      const corrected = await importEditedRow(visible, 'items', liSerial, saved.remark + reviewer, saved.remark + correctedReviewer);
      expect(corrected.json().data).toEqual({ totalRows: 1, updatedCount: 1, notFoundSerials: [], errors: [] });
      expect(await readRemarkState(li.flowId)).toEqual({
        remark: saved.remark + correctedReviewer, remarkTemplate: saved.remarkTemplate + correctedReviewer,
        remarkTenantName: '李明', version: saved.version + 2,
      });
    } finally {
      for (const token of [hidden, visible]) await switchStore(token, storeId);
    }
  });

  it.each([['李明', '华'], ['李', '华'], ['Alice', ' Chen']])(
    '汇总及明细导入无掩码备注，老板 t453s3648 方案：姓名原位原样，其后文字自由（%s + %j）', async (name, suffix) => {
      const hidden = users.get('hidden')!.token;
      const visible = users.get('visible')!.token;
      try {
        for (const token of [hidden, visible]) await switchStore(token, ledgerStoreId);
        const { flowId } = await createLedgerEntry({ businessType: 'JOINT', counterpartyName: name, paymentMethodCode: 'online_collect' });
        const { serialNumber } = await prisma!.withTenant(companyId, (tx) => tx.financeFlowRecord.findUniqueOrThrow({
          where: { id: flowId }, select: { serialNumber: true },
        }));
        const saved = await readRemarkState(flowId);
        const visibleRemark = saved.remark!;
        const maskedRemark = visibleRemark.replace(name, maskPersonName(name));
        const payer = name + suffix;
        for (const viewMode of ['summary', 'items']) {
          for (const [exporter, importer, people] of [
            [hidden, hidden, `${payer}代付；租客${name}`],
            [visible, visible, `家属${payer}代付的`], [hidden, visible, `家属${payer}代付的`],
            [visible, visible, ''], [visible, visible, `张${name}`],
            [hidden, visible, '王华'], [visible, visible, name === '李' ? '王华' : '李华'], [visible, visible, 'ALICE'],
          ]) {
            const result = await importEditedRow(exporter, viewMode, serialNumber,
              exporter === hidden ? maskedRemark : visibleRemark, visibleRemark.replace(name, people), importer);
            expect(result.json().data).toEqual(skippedNamePosition);
            expect(await readRemarkState(flowId)).toEqual(saved);
          }
        }
        let after = saved;
        const saveTailEdit = async (exporter: string, viewMode: string, amountText: string) => {
          const previous = after.remark!;
          const displayed = exporter === hidden ? previous.replaceAll(name, maskPersonName(name)) : previous;
          const remark = visibleRemark.replace('99.70元,', amountText);
          const remarkTemplate = saved.remarkTemplate!.replace('99.70元,', amountText);
          const result = await importEditedRow(exporter, viewMode, serialNumber, displayed, remark, visible);
          expect(result.json().data).toEqual({ totalRows: 1, updatedCount: 1, notFoundSerials: [], errors: [] });
          after = { remark, remarkTemplate, remarkTenantName: name, version: after.version + 1 };
          expect(await readRemarkState(flowId)).toEqual(after);
        };
        for (const viewMode of ['summary', 'items']) {
          for (const [exporter, text] of [
            [visible, suffix], [visible, `${suffix}代付；租客${name}`], [visible, `（代）租客${name}`],
            [hidden, `${suffix}代付；租客${name}`], [visible, `${suffix}代付；租客${name}；经办人${name}`],
            [visible, `；代付人${payer}`],
          ]) {
            await saveTailEdit(exporter, viewMode, `${text}99.70元,`);
          }
        }
        await saveTailEdit(hidden, 'items', `99.70元，已核对：${name}；复核人：${payer}`);
        const edited = after.remark!;
        const unchanged = await importEditedRow(visible, 'summary', serialNumber, edited, edited);
        expect(unchanged.json().data).toEqual({ totalRows: 1, updatedCount: 0, notFoundSerials: [], errors: [] });
        expect(await readRemarkState(flowId)).toEqual(after);
      } finally {
        for (const token of [hidden, visible]) await switchStore(token, storeId);
      }
    },
  );
  describe('SKU-301 工作台与治理账单告警按读取人的金额权限展示', () => {
    type Kind = 'price' | 'deleted' | 'deposit' | 'missing';
    type Sample = { bill: BillRef; visible: Awaited<ReturnType<typeof addAlert>>; other: Awaited<ReturnType<typeof addAlert>> };
    const samples = new Map<Kind, Sample>();
    let admin: string;

    beforeAll(async () => {
      const password = process.env.E2E_SEED_PASSWORD!;
      for (const role of amountRoles) {
        await createUser(role, password);
        await switchStore(users.get(role)!.token, storeId);
      }
      const login = await request('', '/auth/login', 'POST', { account: 'admin@demo.local', password, companyId });
      expect(login.statusCode).toBe(200);
      admin = login.json().data.tokens.accessToken;
      expect(await read(admin, '/auth/me')).toMatchObject({ companyId, isSuperManager: true });
      const day = new Date(Date.UTC(2027, 0, 28));
      await prisma!.withTenant(companyId, async (tx) => {
        const price = await addBill(tx, 'other', 'amount-price', 'MANUAL_ENTRY', day);
        await tx.financeBill.update({ where: { id: price.id }, data: { receivableAmount: '125.00', debtAmount: '125.00' } });
        const deleted = await addBill(tx, 'other', 'amount-deleted', 'MANUAL_ENTRY', day, { deletedAt: new Date() });
        const deposit = await addBill(tx, 'other', 'amount-deposit', 'CONTRACT_CYCLE', day);
        await tx.financeBill.update({ where: { id: deposit.id }, data: { billTerm: '1/2' } });
        const missing = { ...price, id: randomUUID() };
        billIds.push(missing.id);
        for (const [kind, bill] of [['price', price], ['deleted', deleted], ['deposit', deposit], ['missing', missing]] as const) {
          const type = kind === 'deleted' ? 'BILL_DELETED' : 'BILL_AMOUNT_MODIFIED';
          const snapshot = kind === 'missing' ? null : '80.00';
          const visible = await addAlert(tx, bill, type, 'amountVisible', snapshot);
          const other = await addAlert(tx, bill, type, kind === 'deposit' ? 'depositHidden' : 'amountHidden', snapshot);
          samples.set(kind, { bill, visible, other });
        }
      });
    });

    const otherRole = (kind: Kind) => kind === 'deposit' ? 'depositHidden' : 'amountHidden';

    function hiddenTitle(kind: Kind, billCode: string) {
      if (kind === 'missing') return '账单应收金额已修改';
      if (kind === 'deleted') return `高敏操作：账单已被删除作废（${billCode}）`;
      return `账单应收金额已修改（${billCode}）`;
    }

    async function readTodo(token: string, alert: Sample['visible']) {
      const { todos } = await read(token, '/workbench/overview?role=finance');
      const todo = [...todos.unread, ...todos.read].find(({ id }) => id === alert.id);
      expect(todo).toMatchObject({ id: alert.id, typeLabel: alert.alertType, source: 'ALERT' });
      return todo;
    }

    it.each(['price', 'deleted', 'deposit', 'missing'] satisfies Kind[])('工作台同告警 ID：%s 按岗位核对标题和金额', async (kind) => {
      const { bill, visible } = samples.get(kind)!;
      const { title, amount } = await readTodo(users.get('amountVisible')!.token, visible);
      expect({ title, amount }).toEqual(kind === 'missing'
        ? { title: hiddenTitle(kind, bill.billCode), amount: REDACTED_MONEY }
        : { title: visible.summaryText, amount: '80.00' });
      const restricted = await readTodo(users.get(otherRole(kind))!.token, visible);
      expect({ title: restricted.title, amount: restricted.amount }).toEqual({
        title: hiddenTitle(kind, bill.billCode), amount: REDACTED_MONEY,
      });
      const unrestricted = await readTodo(admin, visible);
      expect({ title: unrestricted.title, amount: unrestricted.amount }).toEqual({
        title: visible.summaryText, amount: kind === 'missing' ? null : '80.00',
      });
    });

    it.each(['price', 'deleted', 'deposit', 'missing'] satisfies Kind[])('治理分收件人：%s 列表与确认共用权限且保留快照', async (kind) => {
      const { bill, visible, other } = samples.get(kind)!;
      const token = users.get(otherRole(kind))!.token;
      const full = users.get('amountVisible')!.token;
      for (const [reader, own, notOwn, amountVisible] of [[full, visible, other, kind !== 'missing'], [token, other, visible, false]] as const) {
        const expected = {
          id: own.id, alertType: own.alertType, entityType: 'FinanceBill', entityId: bill.id,
          summaryText: amountVisible ? own.summaryText : hiddenTitle(kind, bill.billCode),
          amountInvolved: amountVisible ? '80.00' : REDACTED_MONEY,
        };
        const alerts = await read(reader, '/audit-alerts');
        expect(alerts.some(({ id }: { id: string }) => id === notOwn.id)).toBe(false);
        expect(alerts.find(({ id }: { id: string }) => id === own.id)).toMatchObject(expected);
        expect(await read(reader, `/audit-alerts/${own.id}/acknowledge`, 'POST')).toMatchObject({ ...expected, isAcknowledged: true });
      }
      const alerts = await read(admin, '/audit-alerts');
      for (const fixture of [visible, other]) {
        const raw = { summaryText: fixture.summaryText, amountInvolved: kind === 'missing' ? null : '80.00' };
        expect(alerts.find(({ id }: { id: string }) => id === fixture.id)).toMatchObject(raw);
        const stored = await prisma!.withTenant(companyId, (tx) => tx.auditTodoAlert.findUniqueOrThrow({ where: { id: fixture.id } }));
        expect({ summaryText: stored.summaryText, amountInvolved: stored.amountInvolved?.toFixed(2) ?? null }).toEqual(raw);
      }
    });
  });
});

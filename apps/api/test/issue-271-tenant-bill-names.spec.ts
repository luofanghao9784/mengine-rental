import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { AUTH_CODES, buildDefaultPositionCorePermissions, normalizeCoreField3BizMatrix } from '@mengine/contracts';
import type { Prisma, TenantTxClient } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { hashPassword, maskPersonName } from '@mengine/domain-rules';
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
  AUTH_CODES.FINANCE_BILL_VIEW,
  AUTH_CODES.FINANCE_FLOW_VIEW,
  AUTH_CODES.APPROVAL_BUSINESS_VIEW,
  AUTH_CODES.APPROVAL_AUDIT_ALERT_ACK,
];
const roles = ['hidden', 'visible', 'roomSalesman'] as const;
type Role = (typeof roles)[number];
type User = { token: string; memberId: string };
type BillRef = { id: string; billCode: string; counterpartyName: string };
type NamedRow = { id: string; counterpartyName: string };

describe('#271 员工读取各出口时统一按房间业务员及姓名字段权限脱敏', () => {
  let app: NestFastifyApplication | undefined;
  let prisma: TenantPrismaService | undefined;
  const userIds: string[] = [];
  const users = new Map<Role, User>();
  const housingId = randomUUID();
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
  let deleteAlert: Awaited<ReturnType<typeof addAlert>>;

  function request(token: string, path: string, method: 'GET' | 'POST' = 'GET', payload?: object) {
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
      const permissions = await tx.platformPermissionCatalog.findMany({ where: { authCode: { in: authCodes } } });
      const position = await tx.positionRole.create({
        data: {
          companyId, roleCode: displayName, roleName: displayName, dataRange: 'COMPANY',
          corePermissions: corePermissions as unknown as Prisma.InputJsonValue,
          fieldMaskingConfig: { viewTenantsName: role !== 'hidden' },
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
        counterpartyType: 'TENANT', counterpartyName: `${label} 租客-${room}`,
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
    const subject = await tx.feeSubject.findFirstOrThrow({ where: { tradeDirection: 'RECEIVABLE' } });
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
        allocations: { create: { companyId, billId: bill.id, billItemId: item.id, allocatedAmount: '20.00' } },
      },
    });
  }

  function addAlert(tx: TenantTxClient, bill: BillRef, alertType: 'BILL_AMOUNT_MODIFIED' | 'BILL_DELETED') {
    const summaryText = alertType === 'BILL_DELETED'
      ? `高敏操作：账单 ${bill.billCode} (${bill.counterpartyName} ¥80.00) 已被删除作废，原因：${label} ${bill.counterpartyName}`
      : `账单 ${bill.billCode} (${bill.counterpartyName}) 应收金额由 ¥60.00 修改为 ¥80.00`;
    return tx.auditTodoAlert.create({
      data: {
        companyId, entityType: 'FinanceBill', entityId: bill.id, alertType, summaryText,
        targetMemberId: users.get(alertType === 'BILL_DELETED' ? 'hidden' : 'visible')!.memberId,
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
      companyCore.JOINT.salesmanSelfBypass = true;
      await tx.businessRuleConfig.update({
        where: { id: rule.id }, data: { rulePayload: companyCore as unknown as Prisma.InputJsonValue },
      });
      previousCompanyCore = { id: rule.id, rulePayload: rule.rulePayload as Prisma.InputJsonValue, updatedAt: rule.updatedAt };

      await tx.housing.create({
        data: {
          id: housingId, companyId, storeId, communityId: DEMO_IDS.communityAlpha1,
          businessType: 'JOINT', houseCode: label, doorNumber: label,
        },
      });
      for (const room of ['own', 'other'] as const) {
        const name = `${label} 租客-${room}`;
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
              counterpartyName: name, refundAccountName: name, legacyTenantBillLineKeys: label, netRefundOrCollect: '80.00',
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
        await tx.financeFlowRecord.deleteMany({ where: { id: { in: flowIds } } });
        await tx.financeBillItem.deleteMany({ where: { billId: { in: billIds } } });
        await tx.financeBill.deleteMany({ where: { id: { in: billIds } } });
        await tx.approvalInstance.deleteMany({ where: { id: { in: Object.values(approvalIds) } } });
        await tx.contractTreaty.deleteMany({ where: { id: { in: Object.values(contractIds) } } });
        await tx.room.deleteMany({ where: { id: { in: Object.values(roomIds) } } });
        await tx.housing.deleteMany({ where: { id: housingId } });
        await tx.companyMember.deleteMany({ where: { userId: { in: userIds } } });
        await tx.positionRole.deleteMany({ where: { roleCode: { in: roles.map((role) => `${label}-${role}`) } } });
      });
      await prisma.runtime.userAccount.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await app?.close();
    }
  });

  function visibleName(role: Role, bill: BillRef) {
    const name = bill.counterpartyName;
    return role === 'visible' || (role === 'roomSalesman' && name.endsWith('-own')) ? name : maskPersonName(name);
  }

  function expectNames(items: NamedRow[], role: Role, ...bills: BillRef[]) {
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
    for (const [alert, bill] of [[priceAlert, cycle], [deleteAlert, removed]] as const) {
      const expectedTitle = alert.summaryText.replaceAll(bill.counterpartyName, visibleName(role, bill));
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
      const projection = {
        payloadSnapshot: {
          counterpartyName: visibleName(role, bill),
          refundAccountName: visibleName(role, bill),
          netRefundOrCollect: '80.00',
        },
      };
      expect(approvals.find((row: { id: string }) => row.id === id)).toMatchObject(projection);
      expect(detail).toMatchObject(projection);
      expect(detail.payloadSnapshot).not.toHaveProperty('legacyTenantBillLineKeys');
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
      counterpartyName: cycle.counterpartyName, refundAccountName: cycle.counterpartyName,
      legacyTenantBillLineKeys: label,
    });
  });
});

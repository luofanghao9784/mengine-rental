import 'reflect-metadata';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '@mengine/domain-rules';
import type { PrismaClient } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

describe('QFT 房间详情弹窗 API', () => {
  let app: NestFastifyApplication;
  let tenantPrisma: TenantPrismaService;
  let prisma: PrismaClient;
  let adminToken = '';
  const createdUserIds: string[] = [];
  const createdMemberIds: string[] = [];
  const createdPositionIds: string[] = [];

  async function req(
    method: 'GET' | 'POST' | 'PUT',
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
    return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : null };
  }

  beforeAll(async () => {
    // 与 vitest 全仓单库：core-e2e 会在合租 A 卧写入维修 160 + 保洁 90 + 购电 92，汇总「其他」会变成 342.00
    const repoRoot = path.resolve(__dirname, '../../..');
    const resetScript = path.join(repoRoot, 'tests/support/reset-demo-database.ts');
    const resetRun = spawnSync('pnpm', ['exec', 'tsx', resetScript], { cwd: repoRoot, stdio: 'inherit', env: process.env });
    if (resetRun.status !== 0) {
      throw new Error(`reset-demo-database exited with status ${resetRun.status ?? 'null'}`);
    }

    app = await NestFactory.create<NestFastifyApplication>(
      AppModule,
      new FastifyAdapter({ logger: false }),
      { logger: false },
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    tenantPrisma = app.get(TenantPrismaService);
    prisma = tenantPrisma.runtime;

    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.status).toBe(200);
    adminToken = login.json.data.tokens.accessToken;
    const workCtx = await req('PUT', '/api/v1/auth/work-context', {
      token: adminToken,
      body: { mode: 'COMPANY' },
    });
    expect(workCtx.status).toBe(200);
  });

  afterAll(async () => {
    for (const id of createdMemberIds) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.companyMember.deleteMany({ where: { id } }),
      );
    }
    for (const id of createdUserIds) {
      await prisma.userAccount.deleteMany({ where: { id } });
    }
    if (createdPositionIds.length > 0) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.positionRole.deleteMany({ where: { id: { in: createdPositionIds } } }),
      );
    }
    await app?.close();
  });

  it('GET /qft-replica/rooms/:id/detail-modal 返回弹窗标题、四块已采面与右栏', async () => {
    const roomId = DEMO_IDS.roomAlphaXuhuiLeased;
    const res = await req('GET', `/api/v1/qft-replica/rooms/${roomId}/detail-modal`, { token: adminToken });
    expect(res.status).toBe(200);
    const data = res.json.data;
    expect(data.modalTitle).toBeTruthy();
    expect(data.roomId).toBe(roomId);
    expect(data.storeId).toBeTruthy();
    expect(data.roomInfo?.basic).toBeTruthy();
    expect(Array.isArray(data.tenantBills)).toBe(true);
    expect(Array.isArray(data.followUps)).toBe(true);
    expect(Array.isArray(data.memos)).toBe(true);
    expect(data.rightRail?.lockLabel).toMatch(/已安装|未安装/);
    expect(data.placeholderTabs).toContain('finance_flows');
    expect(Array.isArray(data.depositBills)).toBe(true);
    expect(Array.isArray(data.contracts)).toBe(true);
    expect(data.placeholderTabs).not.toContain('deposits');
    expect(data.placeholderTabs).not.toContain('contracts');
  });

  it('合租 A 卧账单按科目拆分，其他列不等于整笔应收', async () => {
    const res = await req('GET', `/api/v1/qft-replica/rooms/${DEMO_IDS.roomAlphaJointA}/detail-modal`, {
      token: adminToken,
    });
    expect(res.status).toBe(200);
    for (const billId of [DEMO_IDS.billAlphaSettled, DEMO_IDS.billAlphaOverdue, DEMO_IDS.billAlphaPending]) {
      const row = res.json.data.tenantBills.find((b: { id: string }) => b.id === billId);
      expect(row).toBeTruthy();
      expect(row.otherReceivable).toBe('0.00');
      expect(row.rentReceivable).toBe(row.receivableAmount);
    }
    const overdue = res.json.data.tenantBills.find((b: { id: string }) => b.id === DEMO_IDS.billAlphaOverdue);
    expect(overdue).toBeTruthy();
    expect(overdue.rentReceivable).toBe('2800.00');
    expect(overdue.otherReceivable).toBe('0.00');
    expect(overdue.overdueFee).toBe('85.00');
    expect(res.json.data.billToolbarSummary?.other).toBe('0.00');
    expect(res.json.data.billToolbarSummary?.rent).not.toBe('0.00');
  });

  it('无 activeContractId 时不回退历史租客', async () => {
    const resVacant = await req('GET', `/api/v1/qft-replica/rooms/${DEMO_IDS.roomAlphaXuhuiVacant}/detail-modal`, {
      token: adminToken,
    });
    expect(resVacant.status).toBe(200);
    expect(resVacant.json.data.roomInfo.tenant.tenantName).toBe('—');
    expect(resVacant.json.data.roomInfo.tenant.tenantNature).toBe('-');
    expect(resVacant.json.data.roomInfo.lease).toBeNull();

    const resLeasedNoActive = await req('GET', `/api/v1/qft-replica/rooms/${DEMO_IDS.roomAlphaXuhuiLeased}/detail-modal`, {
      token: adminToken,
    });
    expect(resLeasedNoActive.status).toBe(200);
    expect(resLeasedNoActive.json.data.roomInfo.tenant.tenantName).toBe('—');
  });

  it('有在租合同时展示租客且下期收款日为最早未收房租期', async () => {
    const res = await req('GET', `/api/v1/qft-replica/rooms/${DEMO_IDS.roomAlphaJointA}/detail-modal`, {
      token: adminToken,
    });
    expect(res.status).toBe(200);
    expect(res.json.data.roomInfo.tenant.tenantName).not.toBe('—');
    expect(res.json.data.roomInfo.tenant.tenantNature).toBe('PERSONAL');
    expect(res.json.data.roomInfo.tenant).not.toHaveProperty('gender');
    expect(res.json.data.roomInfo.billReminder.nextRentCollectionDate).toBe('2026-11-01');
  });

  it('在租房间的 tenantContract 只返回当前租客合同 ID 和状态', async () => {
    const res = await req('GET', `/api/v1/qft-replica/rooms/${DEMO_IDS.roomAlphaJointA}/detail-modal`, {
      token: adminToken,
    });
    expect(res.status).toBe(200);
    expect(res.json.data.roomInfo.tenantContract).toEqual({
      id: DEMO_IDS.contractAlphaTenant1,
      contractStatus: 'ACTIVE',
    });
  });

  it.each([DEMO_IDS.roomAlphaXuhuiVacant, DEMO_IDS.roomAlphaXuhuiLeased])(
    '无当前合同的房间 %s 返回 tenantContract 为 null',
    async (roomId) => {
      const res = await req('GET', `/api/v1/qft-replica/rooms/${roomId}/detail-modal`, { token: adminToken });
      expect(res.status).toBe(200);
      expect(res.json.data.roomInfo.tenantContract).toBeNull();
    },
  );

  it.each(['SETTLED_CLOSED', 'TERMINATED'] as const)(
    '仍被房间指向的终态合同 %s 不返回为 tenantContract',
    async (contractStatus) => {
      const where = { id: DEMO_IDS.contractAlphaTenant1 };
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.contractTreaty.update({ where, data: { contractStatus } }),
      );
      try {
        const res = await req('GET', `/api/v1/qft-replica/rooms/${DEMO_IDS.roomAlphaJointA}/detail-modal`, {
          token: adminToken,
        });
        expect(res.status).toBe(200);
        expect(res.json.data.roomInfo.tenantContract).toBeNull();
      } finally {
        await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
          tx.contractTreaty.update({ where, data: { contractStatus: 'ACTIVE' } }),
        );
      }
    },
  );

  it('当前租客纸质合同从电子合同列表排除，仍返回为 tenantContract', async () => {
    const where = { id: DEMO_IDS.contractAlphaTenant1 };
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.contractTreaty.update({ where, data: { contractType: 'PAPER_ARCHIVE' } }),
    );
    try {
      const res = await req('GET', `/api/v1/qft-replica/rooms/${DEMO_IDS.roomAlphaJointA}/detail-modal`, {
        token: adminToken,
      });
      expect(res.status).toBe(200);
      expect(res.json.data.roomInfo.tenantContract).toEqual({
        id: DEMO_IDS.contractAlphaTenant1,
        contractStatus: 'ACTIVE',
      });
      expect(res.json.data.contracts).not.toContainEqual(expect.objectContaining({ id: where.id }));
    } finally {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.contractTreaty.update({ where, data: { contractType: 'STANDARD_ELECTRONIC' } }),
      );
    }
  });

  it('无查看租金权限时逾期费与其他金额一并脱敏，且他店/他公司读不到', async () => {
    const stamp = Date.now();
    const leaseRestrictSlice = {
      landlordFields: {
        landlordName: true,
        landlordPhone: true,
        purchasePrice: true,
        houseDeposit: true,
      },
      tenantFields: {
        tenantName: true,
        tenantPhone: true,
        leasePrice: false,
        tenantDeposit: false,
        assistantName: true,
      },
      creatorSelfBypass: false,
      salesmanSelfBypass: false,
      butlerSelfBypass: false,
    };
    const leasePosRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `QFTMODAL-${stamp}`,
        roleName: `弹窗租金脱敏-${stamp}`,
        dataRange: 'STORE',
        viewHousingDataMode: 1,
        authCodes: ['lease:housing:view', 'whole_look_tenant_info', 'contract:treaty:view', 'joint_look_housing_info'],
        fieldMaskingConfig: {
          viewHouseJoePrice: true,
          viewTenantsHelperName: true,
          viewHouseName: true,
          viewHousePhone: true,
          viewHouseDepositMoney: true,
          viewTenantsName: true,
          viewTenantsPhone: true,
          viewLeasePrice: false,
          viewTenantsDepositMoney: false,
          viewPayInfo: true,
        },
        corePermissions: {
          WHOLE: leaseRestrictSlice,
          JOINT: leaseRestrictSlice,
          CENTRALIZED: leaseRestrictSlice,
        },
        visibleRangePolicy: {
          viewRefineDataMode: 1,
          primaryScopeMode: 'ALL',
          canSeeCityIds: [],
          canSeeStoreIds: [DEMO_IDS.storePudong],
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
        },
      },
    });
    expect(leasePosRes.status).toBe(201);
    const leasePosId = leasePosRes.json.data.id as string;
    createdPositionIds.push(leasePosId);
    const leaseUserId = randomUUID();
    const leaseMemberId = randomUUID();
    createdUserIds.push(leaseUserId);
    createdMemberIds.push(leaseMemberId);
    const leaseAcc = `qft-modal-lease.${stamp}@demo.local`;
    await prisma.userAccount.create({
      data: {
        id: leaseUserId,
        username: leaseAcc,
        realName: '弹窗脱敏测试员',
        phoneEncrypted: `enc-qft-modal-${leaseUserId}`,
        phoneHash: `qft-modal-hash-${leaseUserId}`,
        phoneMasked: '139****8888',
        passwordHash: hashPassword('DemoPass123!'),
        status: 'ACTIVE',
      },
    });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: leaseMemberId,
          companyId: DEMO_IDS.companyAlpha,
          userId: leaseUserId,
          displayName: '弹窗脱敏测试员',
          userNumber: `QFTM-${stamp}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: DEMO_IDS.storePudong,
          positionId: leasePosId,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const leaseLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: leaseAcc, password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    expect(leaseLogin.status).toBe(200);
    const leaseToken = leaseLogin.json.data.tokens.accessToken as string;
    await req('PUT', '/api/v1/auth/work-context', {
      token: leaseToken,
      body: { mode: 'COMPANY' },
    });

    const res = await req('GET', `/api/v1/qft-replica/rooms/${DEMO_IDS.roomAlphaJointA}/detail-modal`, {
      token: leaseToken,
    });
    expect(res.status).toBe(200);
    const overdue = res.json.data.tenantBills.find((b: { id: string }) => b.id === DEMO_IDS.billAlphaOverdue);
    expect(overdue.receivableAmount).toBe('***');
    expect(overdue.overdueFee).toBe('***');
    expect(overdue.rentReceivable).toBe('***');
    expect(overdue.otherReceivable).toBe('***');
    expect(res.json.data.billToolbarSummary).toBeNull();

    // R8 他店：受限账号只看浦东，读取徐汇房间应 404
    const otherStoreRes = await req('GET', `/api/v1/qft-replica/rooms/${DEMO_IDS.roomAlphaXuhuiLeased}/detail-modal`, {
      token: leaseToken,
    });
    expect(otherStoreRes.status).toBe(404);

    // R9 他公司：Beta 管理员读取 Alpha 房间应 404
    const betaLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: 'DemoPass123!', companyId: DEMO_IDS.companyBeta },
    });
    expect(betaLogin.status).toBe(200);
    const betaToken = betaLogin.json.data.tokens.accessToken as string;
    await req('PUT', '/api/v1/auth/work-context', {
      token: betaToken,
      body: { mode: 'COMPANY' },
    });
    const otherCompanyRes = await req('GET', `/api/v1/qft-replica/rooms/${DEMO_IDS.roomAlphaJointA}/detail-modal`, {
      token: betaToken,
    });
    expect(otherCompanyRes.status).toBe(404);
  });

  it('汇总不包含已作废账单', async () => {
    const resBaseline = await req('GET', `/api/v1/qft-replica/rooms/${DEMO_IDS.roomAlphaJointA}/detail-modal`, {
      token: adminToken,
    });
    const totalBaseline = resBaseline.json.data.billToolbarSummary.totalReceivable;
    const cancelledBillId = randomUUID();
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.financeBill.create({
        data: {
          id: cancelledBillId,
          companyId: DEMO_IDS.companyAlpha,
          billCode: `ZD-CANCEL-${Date.now()}`,
          storeId: DEMO_IDS.storePudong,
          housingId: DEMO_IDS.housingAlphaJoint,
          roomId: DEMO_IDS.roomAlphaJointA,
          contractId: DEMO_IDS.contractAlphaTenant1,
          sourceType: 'CONTRACT_CYCLE',
          tradeDirection: 'RECEIVABLE',
          counterpartyType: 'TENANT',
          counterpartyName: '李示例',
          tradeDate: new Date('2026-08-01T00:00:00Z'),
          receivableAmount: '9999.00',
          realAmount: '0.00',
          debtAmount: '9999.00',
          billStatus: 'CANCELLED',
          salesmanMemberId: DEMO_IDS.memberAlphaAgent,
          butlerMemberId: DEMO_IDS.memberAlphaAgent,
          syncStatus: 'SYNCED',
        },
      });
    });
    const resAfter = await req('GET', `/api/v1/qft-replica/rooms/${DEMO_IDS.roomAlphaJointA}/detail-modal`, {
      token: adminToken,
    });
    expect(resAfter.json.data.billToolbarSummary.totalReceivable).toBe(totalBaseline);
    expect(resAfter.json.data.tenantBills.some((b: { id: string }) => b.id === cancelledBillId)).toBe(true);
    const listed = resAfter.json.data.tenantBills.find((b: { id: string }) => b.id === cancelledBillId);
    expect(listed.collectionStatus).toBe('已作废');
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financeBill.delete({ where: { id: cancelledBillId } }),
    ).catch(() => undefined);
  });

  it('无权访问的房间返回 404', async () => {
    const res = await req('GET', `/api/v1/qft-replica/rooms/${crypto.randomUUID()}/detail-modal`, { token: adminToken });
    expect(res.status).toBe(404);
  });
});
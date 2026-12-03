import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import * as XLSX from 'xlsx';
import { AUTH_CODES, type SwitchWorkContextRequest, type WorkContextOptionsDto } from '@mengine/contracts';
import type { Prisma } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { addMoney, encryptPii, hashPassword, hmacBlindIndex, maskPhone, NEW_CONTRACT_LIFECYCLE_VERSION, shanghaiContractToday, subMoney, type TenantCheckoutSettlementLine } from '@mengine/domain-rules';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { resolveTenantFromBearer } from '../src/common/resolve-tenant-bearer';
import { FinanceService } from '../src/modules/finance/finance.service';
import { IamController } from '../src/modules/iam/iam.controller';
import { IamService } from '../src/modules/iam/iam.service';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

function makeValidIdCard(prefix14 = '11010119900101', seq = '001'): string {
  const body17 = `${prefix14}${seq}`;
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const codes = '10X98765432';
  let sum = 0;
  for (let i = 0; i < 17; i += 1) {
    sum += Number(body17[i]) * weights[i];
  }
  return `${body17}${codes[sum % 11]}`;
}

function buildBillsExcelBase64(partyName: string, houseCode = ''): string {
  const sheet = XLSX.utils.aoa_to_sheet([
    ['房源编号', '收付款人', '收付标记', '应收付日', '应收付金额'],
    [houseCode, partyName, '应收', '2032-05-01', 123.45],
  ]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, '第1页');
  return XLSX.write(workbook, { type: 'base64', bookType: 'xlsx' }) as string;
}

describe('审核 6110377534 后端根因修复集成验证（#1 #3 #4）', () => {
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  let adminToken: string;
  let staffAToken: string;
  let storeA: string;
  let storeB: string;
  let housingA: string;
  let roomA: string;
  let roomASign: string;
  let roomADelivery: string;
  let housingB: string;
  let roomB: string;
  let staffAMemberId: string;
  let staffBMemberId: string;
  const companyId = DEMO_IDS.companyAlpha;
  const tag = `rv611-${randomUUID().slice(0, 8)}`;

  async function request(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    route: string,
    payload?: Record<string, unknown>,
    token = adminToken,
  ) {
    const response = await app.inject({
      method,
      url: `/api/v1${route}`,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        'idempotency-key': randomUUID(),
      },
      payload,
    });
    return {
      status: response.statusCode,
      body: response.body ? response.json() : undefined,
    };
  }

  async function selectWorkContext(selection: SwitchWorkContextRequest, token = adminToken) {
    const res = await request('PUT', '/auth/work-context', selection, token);
    expect(res.status).toBe(200);
    return res.body.data as WorkContextOptionsDto;
  }

  async function expectConcurrentApprovalDecision(approvalId: string, competingDecision: 'APPROVE' | 'REJECT') {
    const route = `/approvals/${approvalId}`;
    const decide = (decision: 'APPROVE' | 'REJECT') => request('POST', `${route}/decision`, { decision, version: 1 });
    const withTenant = prisma.withTenant.bind(prisma);
    let notifyFirstRead!: () => void;
    let releaseFirstDecision!: () => void;
    const firstRead = new Promise<void>((resolve) => { notifyFirstRead = resolve; });
    const secondRead = new Promise<void>((resolve) => { releaseFirstDecision = resolve; });
    let reads = 0;

    // 两笔事务都从 PostgreSQL 读到旧版本，再让通过请求先提交。
    const observer = vi.spyOn(prisma, 'withTenant').mockImplementation((id, work) =>
      withTenant(id, (tx) => {
        const approvals = new Proxy(tx.approvalInstance, {
          get(delegate, method, receiver) {
            if (method !== 'findUnique') return Reflect.get(delegate, method, receiver);
            return async (args: Prisma.ApprovalInstanceFindUniqueArgs) => {
              const approval = await delegate.findUnique(args);
              if (args.where.id === approvalId && !args.include && approval?.version === 1) {
                reads += 1;
                if (reads === 1) {
                  notifyFirstRead();
                  await secondRead;
                } else {
                  releaseFirstDecision();
                  await firstDecision;
                }
              }
              return approval;
            };
          },
        });
        return work(new Proxy(tx, {
          get(target, key, receiver) {
            return key === 'approvalInstance' ? approvals : Reflect.get(target, key, receiver);
          },
        }));
      }),
    );

    const firstDecision = decide('APPROVE');
    try {
      await Promise.race([firstRead, firstDecision]);
      expect(reads).toBe(1);
      const secondDecision = decide(competingDecision).finally(releaseFirstDecision);
      const [approved, conflicted] = await Promise.all([firstDecision, secondDecision]);
      expect(reads).toBe(2);
      expect(approved.status).toBe(200);
      expect(conflicted.status).toBe(409);
      expect(conflicted.body.error.code).toBe('VERSION_CONFLICT');
    } finally {
      observer.mockRestore();
    }

    const detail = await request('GET', route);
    expect(detail.status).toBe(200);
    expect(detail.body.data).toMatchObject({
      auditStatus: 'APPROVED', currentStepNo: 2, version: 2,
      steps: [{ stepNo: 1, decision: 'APPROVE' }],
    });
    const events = await prisma.withTenant(companyId, (tx) => tx.domainOutboxEvent.count({
      where: { aggregateType: 'ApprovalInstance', aggregateId: approvalId, eventType: 'approval.decided' },
    }));
    expect(events).toBe(1);
  }

  function buildRegisterTenantPayload(params: {
    housingId: string;
    roomId: string;
    reservedCustomerId?: string;
    name: string;
  }) {
    return {
      housingId: params.housingId,
      roomId: params.roomId,
      businessType: 'WHOLE',
      contractType: 'PAPER_ARCHIVE',
      registrationType: 'NEW_SIGN',
      tenantNature: 'PERSONAL',
      name: params.name,
      phone: '13800138099',
      identityType: 'ID_CARD',
      idCard: makeValidIdCard(),
      leaseStarttime: '2032-06-01',
      leaseEndtime: '2033-05-31',
      limitYear: 1,
      limitMonth: 0,
      limitDay: 0,
      leasePrice: '2800.00',
      depositMoney: '2800.00',
      paymentMethod: 1,
      beforePostpone: 'ADVANCE',
      advanceDay: 15,
      reservedCustomerId: params.reservedCustomerId,
    };
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(TenantPrismaService);

    const password = 'TestReview611Pass123!';
    const staffAAccount = `${tag}-a@example.invalid`;
    const staffBAccount = `${tag}-b@example.invalid`;

    const [userA, userB] = await Promise.all([
      prisma.runtime.userAccount.create({
        data: {
          username: staffAAccount,
          realName: '测试业务员甲',
          phoneEncrypted: encryptPii('13800001001'),
          phoneHash: hmacBlindIndex(staffAAccount),
          phoneMasked: '138****1001',
          passwordHash: hashPassword(password),
        },
      }),
      prisma.runtime.userAccount.create({
        data: {
          username: staffBAccount,
          realName: '测试业务员乙',
          phoneEncrypted: encryptPii('13800001002'),
          phoneHash: hmacBlindIndex(staffBAccount),
          phoneMasked: '138****1002',
          passwordHash: hashPassword(password),
        },
      }),
    ]);

    await prisma.withTenant(companyId, async (tx) => {
      const city = await tx.companyCity.create({
        data: { companyId, cityCode: tag, cityName: '审核验证市' },
      });
      const community = await tx.propertyCommunity.create({
        data: { companyId, cityId: city.id, communityName: '审核验证小区', address: '审核验证路1号' },
      });
      const sA = await tx.storeFront.create({
        data: { companyId, cityId: city.id, storeCode: `${tag}-A`, storeName: '审核甲店' },
      });
      const sB = await tx.storeFront.create({
        data: { companyId, cityId: city.id, storeCode: `${tag}-B`, storeName: '审核乙店' },
      });
      storeA = sA.id;
      storeB = sB.id;

      const selfPos = await tx.positionRole.create({
        data: { companyId, roleCode: `${tag}-self`, roleName: '审核私海职位', dataRange: 'SELF' },
      });
      const requiredCodes = [
        AUTH_CODES.LEASE_HOUSING_VIEW,
        AUTH_CODES.CONTRACT_TREATY_CREATE,
      ];
      const perms = await tx.platformPermissionCatalog.findMany({
        where: { authCode: { in: requiredCodes } },
      });
      expect(perms).toHaveLength(requiredCodes.length);
      await tx.positionPermission.createMany({
        data: perms.map((p) => ({
          companyId,
          positionId: selfPos.id,
          permissionId: p.id,
          authCode: p.authCode,
        })),
        skipDuplicates: true,
      });

      const memA = await tx.companyMember.create({
        data: {
          companyId,
          userId: userA.id,
          positionId: selfPos.id,
          storeId: storeA,
          userNumber: `${tag}-MA`,
          displayName: '测试业务员甲',
        },
      });
      const memB = await tx.companyMember.create({
        data: {
          companyId,
          userId: userB.id,
          positionId: selfPos.id,
          storeId: storeA,
          userNumber: `${tag}-MB`,
          displayName: '测试业务员乙',
        },
      });
      staffAMemberId = memA.id;
      staffBMemberId = memB.id;

      const hA = await tx.housing.create({
        data: {
          companyId,
          storeId: storeA,
          communityId: community.id,
          businessType: 'WHOLE',
          houseCode: `${tag}-HA`,
          doorNumber: '1栋101',
          salesmanMemberId: staffAMemberId,
          creatorMemberId: staffAMemberId,
        },
      });
      housingA = hA.id;

      const rA = await tx.room.create({
        data: {
          companyId,
          storeId: storeA,
          housingId: housingA,
          businessType: 'WHOLE',
          houseCode: `${tag}-RA`,
          roomNumber: '101A',
          pricingAmount: '2800.00',
          leaseState: 'VACANT',
          salesmanMemberId: staffAMemberId,
          creatorMemberId: staffAMemberId,
        },
      });
      roomA = rA.id;

      const rASign = await tx.room.create({
        data: {
          companyId,
          storeId: storeA,
          housingId: housingA,
          businessType: 'WHOLE',
          houseCode: `${tag}-RS`,
          roomNumber: '102A',
          pricingAmount: '2800.00',
          leaseState: 'VACANT',
        },
      });
      roomASign = rASign.id;

      const rADeliv = await tx.room.create({
        data: {
          companyId,
          storeId: storeA,
          housingId: housingA,
          businessType: 'WHOLE',
          houseCode: `${tag}-RD`,
          roomNumber: '103A',
          pricingAmount: '2800.00',
          leaseState: 'VACANT',
        },
      });
      roomADelivery = rADeliv.id;

      const hB = await tx.housing.create({
        data: {
          companyId,
          storeId: storeB,
          communityId: community.id,
          businessType: 'WHOLE',
          houseCode: `${tag}-HB`,
          doorNumber: '2栋201',
        },
      });
      housingB = hB.id;

      const rB = await tx.room.create({
        data: {
          companyId,
          storeId: storeB,
          housingId: housingB,
          businessType: 'WHOLE',
          houseCode: `${tag}-RB`,
          roomNumber: '201B',
          pricingAmount: '2900.00',
          leaseState: 'VACANT',
        },
      });
      roomB = rB.id;
    });

    const adminLogin = await request(
      'POST',
      '/auth/login',
      { account: 'admin@demo.local', password: 'DemoPass123!', companyId },
      '',
    );
    expect(adminLogin.status).toBe(200);
    adminToken = adminLogin.body.data.tokens.accessToken;

    const staffLogin = await request(
      'POST',
      '/auth/login',
      { account: staffAAccount, password, companyId },
      '',
    );
    expect(staffLogin.status).toBe(200);
    staffAToken = staffLogin.body.data.tokens.accessToken;
  });

  afterAll(async () => {
    await app?.close();
  });

  it('#1 同企业跨店切换后，携带原甲店工作范围导入无房源编号账单被 409 拒绝且零落库；携带当前乙店范围才记入乙店', async () => {
    const optA = await selectWorkContext({ mode: 'STORE', storeId: storeA });
    const optB = await selectWorkContext({ mode: 'STORE', storeId: storeB });

    const staleParty = `跨店拦截客户-${tag}`;
    const staleRes = await request('POST', '/finance/bills/import', {
      fileName: 'store-a-bills.xlsx',
      dataBase64: buildBillsExcelBase64(staleParty),
      expectedWorkContext: optA.context,
    });
    expect(staleRes.status).toBe(409);
    expect(staleRes.body.error.code).toBe('CONFLICT');

    const [countInA, countInB] = await prisma.withTenant(companyId, (tx) =>
      Promise.all([
        tx.financeBill.count({ where: { storeId: storeA, counterpartyName: staleParty } }),
        tx.financeBill.count({ where: { storeId: storeB, counterpartyName: staleParty } }),
      ]),
    );
    expect(countInA).toBe(0);
    expect(countInB).toBe(0);

    const freshParty = `乙店有效客户-${tag}`;
    const okRes = await request('POST', '/finance/bills/import', {
      fileName: 'store-b-bills.xlsx',
      dataBase64: buildBillsExcelBase64(freshParty),
      expectedWorkContext: optB.context,
    });
    expect(okRes.status).toBe(201);
    expect(okRes.body.data.successCount).toBe(1);
    expect(okRes.body.data.failedCount).toBe(0);

    const saved = await prisma.withTenant(companyId, (tx) =>
      tx.financeBill.findFirstOrThrow({ where: { counterpartyName: freshParty } }),
    );
    expect(saved.storeId).toBe(storeB);
  });

  it('#3 跨店切换或私海失权后，客源详情、签约前校验与正式签约均按当前身份范围返回 404', async () => {
    const rcStoreA = await prisma.withTenant(companyId, (tx) =>
      tx.reserveCustomer.create({
        data: {
          companyId,
          storeId: storeA,
          publicOrPrivate: 1,
          clientSurname: '跨店客源甲',
          clientState: 'FOLLOWING',
        },
      }),
    );

    await selectWorkContext({ mode: 'STORE', storeId: storeA });
    const inStoreA = await request('GET', `/crm/reserve-customers/${rcStoreA.id}`);
    expect(inStoreA.status).toBe(200);
    expect(inStoreA.body.data.id).toBe(rcStoreA.id);

    await selectWorkContext({ mode: 'STORE', storeId: storeB });
    const crossStoreDetail = await request('GET', `/crm/reserve-customers/${rcStoreA.id}`);
    expect(crossStoreDetail.status).toBe(404);

    const crossPayload = buildRegisterTenantPayload({
      housingId: housingB,
      roomId: roomB,
      reservedCustomerId: rcStoreA.id,
      name: '跨店签约客户',
    });
    const crossCheck = await request('POST', '/contracts/register-tenant/check', crossPayload);
    expect(crossCheck.status).toBe(404);
    expect(crossCheck.body.error.message).toBe('关联预定客户不存在或不在当前可见范围内');

    const crossSign = await request('POST', '/contracts/register-tenant', crossPayload);
    expect(crossSign.status).toBe(404);
    expect(crossSign.body.error.message).toBe('关联预定客户不存在或不在当前可见范围内');

    // SELF 权限员工私海客源：本人在私海内时可查可校验，转给他人失权后三接口均 404
    const rcSelf = await prisma.withTenant(companyId, (tx) =>
      tx.reserveCustomer.create({
        data: {
          companyId,
          storeId: storeA,
          publicOrPrivate: 1,
          clientSurname: '私海客户甲',
          clientState: 'FOLLOWING',
          createdByMemberId: staffAMemberId,
          salesmanMemberId: staffAMemberId,
          followerMemberId: staffAMemberId,
        },
      }),
    );

    const selfBeforeDetail = await request('GET', `/crm/reserve-customers/${rcSelf.id}`, undefined, staffAToken);
    expect(selfBeforeDetail.status).toBe(200);
    expect(selfBeforeDetail.body.data.id).toBe(rcSelf.id);

    const selfPayload = buildRegisterTenantPayload({
      housingId: housingA,
      roomId: roomA,
      reservedCustomerId: rcSelf.id,
      name: '私海签约客户',
    });
    const selfBeforeCheck = await request('POST', '/contracts/register-tenant/check', selfPayload, staffAToken);
    expect(selfBeforeCheck.status).toBe(200);

    await prisma.withTenant(companyId, (tx) =>
      tx.reserveCustomer.update({
        where: { id: rcSelf.id },
        data: {
          salesmanMemberId: staffBMemberId,
          followerMemberId: staffBMemberId,
        },
      }),
    );

    const selfAfterDetail = await request('GET', `/crm/reserve-customers/${rcSelf.id}`, undefined, staffAToken);
    expect(selfAfterDetail.status).toBe(404);

    const selfAfterCheck = await request('POST', '/contracts/register-tenant/check', selfPayload, staffAToken);
    expect(selfAfterCheck.status).toBe(404);
    expect(selfAfterCheck.body.error.message).toBe('关联预定客户不存在或不在当前可见范围内');

    const selfAfterSign = await request('POST', '/contracts/register-tenant', selfPayload, staffAToken);
    expect(selfAfterSign.status).toBe(404);
    expect(selfAfterSign.body.error.message).toBe('关联预定客户不存在或不在当前可见范围内');
  });

  it('#4 签约单事务同步标记客源 SIGNED，交割审批单事务落库物品与审批单且空列表 400 不清空旧物品', async () => {
    await selectWorkContext({ mode: 'STORE', storeId: storeA });

    const rcSign = await prisma.withTenant(companyId, (tx) =>
      tx.reserveCustomer.create({
        data: {
          companyId,
          storeId: storeA,
          publicOrPrivate: 1,
          clientSurname: '单事务签约客户',
          clientState: 'FOLLOWING',
        },
      }),
    );

    const signRes = await request(
      'POST',
      '/contracts/register-tenant',
      buildRegisterTenantPayload({
        housingId: housingA,
        roomId: roomASign,
        reservedCustomerId: rcSign.id,
        name: '单事务签约租客',
      }),
    );
    expect(signRes.status).toBe(201);

    const [createdContract, updatedCustomer] = await prisma.withTenant(companyId, (tx) =>
      Promise.all([
        tx.contractTreaty.findUniqueOrThrow({ where: { id: signRes.body.data.id } }),
        tx.reserveCustomer.findUniqueOrThrow({ where: { id: rcSign.id } }),
      ]),
    );
    expect((createdContract.contractExtrasJson as Record<string, unknown>).reservedCustomerId).toBe(rcSign.id);
    expect(updatedCustomer.clientState).toBe('SIGNED');

    // 单笔保存交割物品并提交交割单审批
    const deliveryRoute = `/rooms/${roomADelivery}`;
    const initialDelivery = await request('GET', `${deliveryRoute}/delivery-assets`);
    const delivRes = await request('POST', `${deliveryRoute}/submit-delivery-approval`, {
      expectedVersion: initialDelivery.body.data.version,
      items: [
        {
          itemCode: 'AC_TEST',
          itemName: '测试空调',
          quantity: 1,
          unitValue: '1800.00',
          condition: 'GOOD',
          isVerified: true,
        },
      ],
    });
    expect(delivRes.status).toBe(200);

    const [savedAssets, savedApprovals] = await prisma.withTenant(companyId, (tx) =>
      Promise.all([
        tx.roomDeliveryAsset.findMany({ where: { roomId: roomADelivery } }),
        tx.approvalInstance.findMany({
          where: {
            bizScene: 'DELIVERY_ORDER',
            bizEntityType: 'Room',
            bizEntityId: roomADelivery,
          },
        }),
      ]),
    );
    expect(savedAssets).toHaveLength(1);
    expect(savedAssets[0]?.itemCode).toBe('AC_TEST');
    expect(savedAssets[0]?.itemName).toBe('测试空调');
    expect(savedAssets[0]?.isVerified).toBe(false);
    expect(savedApprovals).toHaveLength(1);
    expect(savedApprovals[0]?.auditStatus).toBe('PENDING');

    // 传入空 items 数组必须返回 400 且不得删除已有交割物品
    const updatedDelivery = await request('GET', `${deliveryRoute}/delivery-assets`);
    const emptyDelivRes = await request('POST', `${deliveryRoute}/submit-delivery-approval`, {
      expectedVersion: updatedDelivery.body.data.version,
      items: [],
    });
    expect(emptyDelivRes.status).toBe(400);

    const remainingAssets = await prisma.withTenant(companyId, (tx) =>
      tx.roomDeliveryAsset.findMany({ where: { roomId: roomADelivery } }),
    );
    expect(remainingAssets).toHaveLength(1);
    expect(remainingAssets[0]?.itemName).toBe('测试空调');
  });
  it('仅有合同创建权限的员工不能通过两个签约入口修改客源', async () => {
    const permission = await prisma.withTenant(companyId, async (tx) => {
      const member = await tx.companyMember.findUniqueOrThrow({ where: { id: staffAMemberId } });
      const view = await tx.positionPermission.findFirstOrThrow({
        where: { positionId: member.positionId, authCode: AUTH_CODES.LEASE_HOUSING_VIEW },
      });
      await tx.positionPermission.delete({ where: { id: view.id } });
      return view;
    });
    try {
      const payload = buildRegisterTenantPayload({
        housingId: housingA, roomId: roomA, reservedCustomerId: randomUUID(), name: '客源权限验证',
      });
      for (const route of ['/contracts', '/contracts/register-tenant']) {
        const denied = await request('POST', route, payload, staffAToken);
        expect(denied.status).toBe(403);
        expect(denied.body.error.message).toBe('缺少客源查看权限');
      }
    } finally {
      await prisma.withTenant(companyId, (tx) => tx.positionPermission.create({ data: permission }));
    }
  });

  it('旧企业已鉴权的退出晚于切企到达时，新企业仍可刷新并退出', async () => {
    const login = await request('POST', '/auth/login', { account: 'admin@demo.local', password: 'DemoPass123!', companyId }, '');
    expect(login.status).toBe(200);
    const token = login.body.data.tokens.accessToken;
    const originalTenant = await resolveTenantFromBearer(prisma, `Bearer ${token}`, randomUUID());
    expect(originalTenant?.companyId).toBe(companyId);
    const iam = app.get(IamService);
    const logout = iam.logout.bind(iam);
    let enterLogout!: () => void;
    let finishLogout!: () => void;
    const entered = new Promise<void>((resolve) => { enterLogout = resolve; });
    const canFinish = new Promise<void>((resolve) => { finishLogout = resolve; });
    const logoutSpy = vi.spyOn(iam, 'logout').mockImplementationOnce(async (tenant) => {
      enterLogout();
      await canFinish;
      return logout(tenant);
    });
    const lateLogout = request('POST', '/auth/logout', undefined, token);
    await entered;
    const switched = await request('POST', '/auth/switch-company', { companyId: DEMO_IDS.companyBeta }, token)
      .finally(finishLogout);
    const replaced = await lateLogout;
    logoutSpy.mockRestore();
    expect(switched.status).toBe(200);
    expect(replaced.status).toBe(409);
    expect(replaced.body.error.code).toBe('SESSION_REPLACED');
    const refreshed = await request('POST', '/auth/refresh', { refreshToken: switched.body.data.refreshToken }, '');
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.data.activeCompanyId).toBe(DEMO_IDS.companyBeta);
    const newToken = refreshed.body.data.accessToken;
    const currentTenant = await resolveTenantFromBearer(prisma, `Bearer ${newToken}`, randomUUID());
    expect(currentTenant?.companyId).toBe(DEMO_IDS.companyBeta);
    expect((await request('POST', '/auth/logout', undefined, newToken)).status).toBe(204);
    await expect(app.get(IamController).logout(currentTenant!)).rejects.toMatchObject({
      status: 410, errorCode: 'SESSION_INACTIVE',
    });
    expect((await request('POST', '/auth/refresh', { refreshToken: refreshed.body.data.refreshToken }, '')).status).toBe(401);
  });

  it('同版本并发提交只有一笔成功，旧审批不能核验新物品，估值保留到分', async () => {
    await selectWorkContext({ mode: 'STORE', storeId: storeA });
    const route = `/rooms/${roomADelivery}`;
    const read = () => request('GET', `${route}/delivery-assets`);
    const initial = await read();
    const empty = await request('PUT', `${route}/delivery-assets`, {
      expectedVersion: initial.body.data.version, items: [],
    });
    expect(empty.status).toBe(200);
    const submit = (code: string, expectedVersion: string) => request('POST', `${route}/submit-delivery-approval`, {
      expectedVersion,
      items: [{ itemCode: code, itemName: code, unitValue: '999999999999.99', quantity: 999 }],
    });
    const racing = await Promise.all(['A', 'B'].map((code) => submit(code, empty.body.data.version)));
    expect(racing.map((result) => result.status).sort()).toEqual([200, 409]);
    const winnerIndex = racing.findIndex((result) => result.status === 200);
    expect(racing[1 - winnerIndex]!.body.error.code).toBe('VERSION_CONFLICT');
    const first = await read();
    const submissions = [...racing];
    submissions[1 - winnerIndex] = await submit(winnerIndex === 0 ? 'B' : 'A', first.body.data.version);
    expect(submissions.map((result) => result.status)).toEqual([200, 200]);
    const assets = await read();
    expect(assets.body.data.items).toHaveLength(1);
    const [current] = assets.body.data.items;
    const approvals = await prisma.withTenant(companyId, (tx) => tx.approvalInstance.findMany({
      where: { id: { in: submissions.map((result) => result.body.data.approvalId) } },
    }));
    expect(approvals).toHaveLength(2);
    for (const approval of approvals) {
      expect(approval.payloadSnapshot).toMatchObject({ totalValue: '998999999999990.01' });
    }
    const currentIndex = current.itemCode === 'A' ? 0 : 1;
    const supersededId = submissions[1 - currentIndex]!.body.data.approvalId;
    const decide = (id: string) => request('POST', `/approvals/${id}/decision`, { version: 1, decision: 'APPROVE' });
    expect((await decide(supersededId)).status).toBe(409);
    const stale = await prisma.withTenant(companyId, (tx) => tx.approvalInstance.findUniqueOrThrow({ where: { id: supersededId } }));
    expect(stale.auditStatus).toBe('PENDING');
    expect((await read()).body.data.items[0].isVerified).toBe(false);
    expect((await decide(submissions[currentIndex]!.body.data.approvalId)).status).toBe(200);
    expect((await read()).body.data.items[0].isVerified).toBe(true);
  });

  it('过期或缺少版本的清单不能覆盖新物品，两个保存入口保留空单价', async () => {
    await selectWorkContext({ mode: 'STORE', storeId: storeA });
    const roomRoute = `/rooms/${roomADelivery}`;
    const assetsRoute = `${roomRoute}/delivery-assets`;
    const approvalRoute = `${roomRoute}/submit-delivery-approval`;
    const initial = await request('GET', assetsRoute);
    const original = { itemCode: 'CHAIR', itemName: '椅子', quantity: 1, unitValue: null };
    const created = await request('PUT', assetsRoute, { expectedVersion: initial.body.data.version, items: [original] });
    expect(created.status).toBe(200);
    const oldVersion = created.body.data.version;
    const added = { itemCode: 'TABLE', itemName: '桌子', quantity: 1, unitValue: '0.00' };
    const saved = await request('PUT', assetsRoute, { expectedVersion: oldVersion, items: [original, added] });
    expect(saved.status).toBe(200);
    expect(saved.body.data.items).toMatchObject([original, added]);

    const staleItems = [{ ...original, quantity: 2 }];
    for (const [method, route] of [['PUT', assetsRoute], ['POST', approvalRoute]] as const) {
      const stale = await request(method, route, { expectedVersion: oldVersion, items: staleItems });
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe('VERSION_CONFLICT');
      expect((await request(method, route, { items: staleItems })).status).toBe(400);
    }
    expect((await request('GET', assetsRoute)).body.data).toEqual(saved.body.data);

    const submitted = await request('POST', approvalRoute, {
      expectedVersion: saved.body.data.version,
      items: [{ ...original, quantity: 2 }, added],
    });
    expect(submitted.status).toBe(200);
    expect((await request('GET', assetsRoute)).body.data.items).toMatchObject([
      { ...original, quantity: 2, isVerified: false },
      { ...added, isVerified: false },
    ]);
  });

  it('同版本并发通过退定金审批只生成一张 100 元应付账单', async () => {
    await selectWorkContext({ mode: 'STORE', storeId: storeA });
    const approval = await prisma.withTenant(companyId, async (tx) => {
      const room = await tx.room.create({
        data: {
          companyId, storeId: storeA, housingId: housingA, businessType: 'WHOLE',
          houseCode: `${tag}-REFUND`, roomNumber: '104A', pricingAmount: '2800.00', leaseState: 'RESERVED',
        },
      });
      const earnestBill = await tx.financeBill.create({
        data: {
          companyId, storeId: storeA, housingId: housingA, roomId: room.id,
          billCode: `${tag}-REFUND-EARN`, sourceType: 'DEPOSIT_EARNEST', tradeDirection: 'RECEIVABLE',
          counterpartyType: 'TENANT', counterpartyName: '测试-勿用退定金客',
          tradeDate: new Date(), receivableAmount: '100.00', realAmount: '0.00', debtAmount: '100.00',
          billStatus: 'PENDING',
        },
      });
      return tx.approvalInstance.create({
        data: {
          companyId, storeId: storeA, approvalNo: `${tag}-REFUND`, bizScene: 'EARNEST_REFUND',
          bizEntityType: 'Room', bizEntityId: room.id, requiredAuthCode: AUTH_CODES.APPROVAL_BUSINESS_DECIDE,
          applicantMemberId: DEMO_IDS.memberAlphaAdmin,
          payloadSnapshot: { earnestBillId: earnestBill.id, refundAmount: '100.00', reason: '测试-勿用退定金' },
        },
      });
    });

    await expectConcurrentApprovalDecision(approval.id, 'APPROVE');

    const bills = await prisma.withTenant(companyId, (tx) => tx.financeBill.findMany({
      where: { roomId: approval.bizEntityId, sourceType: 'DEPOSIT_EARNEST' },
      include: { items: true },
    }));
    expect(bills).toHaveLength(2);
    const payable = bills.filter((b) => b.tradeDirection === 'PAYABLE');
    expect(payable).toHaveLength(1);
    const [bill] = payable;
    expect(bill.receivableAmount.toFixed(2)).toBe('100.00');
    expect(bill.debtAmount.toFixed(2)).toBe('100.00');
    expect(bill.items).toHaveLength(1);
    expect(bill.items[0].amount.toFixed(2)).toBe('100.00');
    const receivable = bills.filter((b) => b.tradeDirection === 'RECEIVABLE');
    expect(receivable).toHaveLength(1);
    expect(receivable[0].billStatus).toBe('CANCELLED');
  });

  it('交割单通过提交后，已读到同一旧版本的驳回返回 409，原物品保持已核验', async () => {
    await selectWorkContext({ mode: 'STORE', storeId: storeA });
    const route = `/rooms/${roomADelivery}`;
    const read = () => request('GET', `${route}/delivery-assets`);
    const initial = await read();
    expect(initial.status).toBe(200);
    const submitted = await request('POST', `${route}/submit-delivery-approval`, {
      expectedVersion: initial.body.data.version,
      items: [{ itemCode: 'DESK', itemName: '测试-勿用书桌', quantity: 1 }],
    });
    expect(submitted.status).toBe(200);
    const before = await read();
    expect(before.status).toBe(200);
    expect(before.body.data.items).toMatchObject([{ itemCode: 'DESK', isVerified: false }]);
    const [asset] = before.body.data.items;

    await expectConcurrentApprovalDecision(submitted.body.data.approvalId, 'REJECT');

    const after = await read();
    expect(after.status).toBe(200);
    expect(after.body.data.items).toMatchObject([{ id: asset.id, itemCode: 'DESK', isVerified: true }]);
  });

  describe('不同审批单对同一业务的财务写入', () => {
    const gateWhere = {
      companyId_scopeType_scopeId_ruleDomain_ruleKey: {
        companyId, scopeType: 'COMPANY', scopeId: companyId, ruleDomain: 'AUDIT_GATE', ruleKey: 'contract_gates',
      },
    } satisfies Prisma.BusinessRuleConfigWhereUniqueInput;
    let originalGates: Prisma.JsonValue;
    const couponFixtures: Array<{ roomId: string; housingId?: string }> = [];

    beforeAll(async () => {
      await selectWorkContext({ mode: 'STORE', storeId: storeA });
      await prisma.withTenant(companyId, async (tx) => {
        const config = await tx.businessRuleConfig.findUniqueOrThrow({ where: gateWhere });
        originalGates = config.rulePayload;
        await tx.businessRuleConfig.update({
          where: gateWhere,
          data: { rulePayload: {
            ...(originalGates as Prisma.JsonObject),
            earnestRegister: true, earnestRefund: true, repairCreditPost: true,
            tenantsBefore: false, tenantsAfter: false, tenantCheckout: false,
          } },
        });
      });
    });

    afterAll(async () => {
      if (originalGates !== undefined) {
        await prisma.withTenant(companyId, (tx) => tx.businessRuleConfig.update({
          where: gateWhere, data: { rulePayload: originalGates as Prisma.InputJsonValue },
        }));
      }
    });

    afterEach(async () => {
      if (!couponFixtures.length) return;
      const fixtures = couponFixtures.splice(0);
      const roomIds = { in: fixtures.map(({ roomId }) => roomId) };
      const housingIds = fixtures.flatMap(({ housingId }) => housingId ? [housingId] : []);
      // API spec 共用数据库，退房后留下的空置房也会进入后续工作台统计。
      await prisma.withTenant(companyId, async (tx) => {
        const contracts = await tx.contractTreaty.findMany({ where: { roomId: roomIds }, select: { id: true } });
        const contractIds = { in: contracts.map(({ id }) => id) };
        const bills = await tx.financeBill.findMany({
          where: { OR: [{ roomId: roomIds }, { contractId: contractIds }] },
          select: { id: true },
        });
        const billIds = { in: bills.map(({ id }) => id) };
        const approvals = await tx.approvalInstance.findMany({
          where: { OR: [
            { bizEntityType: 'FinanceBill', bizEntityId: billIds },
            { bizEntityType: 'ContractTreaty', bizEntityId: contractIds },
            { bizEntityType: 'Room', bizEntityId: roomIds },
          ] },
          select: { id: true },
        });
        const approvalIds = { in: approvals.map(({ id }) => id) };
        await tx.approvalInstance.deleteMany({ where: { id: approvalIds } });
        const flows = await tx.financeFlowRecord.findMany({
          where: { allocations: { some: { billId: billIds }, every: { billId: billIds } } },
          select: { id: true },
        });
        const flowIds = { in: flows.map(({ id }) => id) };
        const fixtureEntityIds = { in: [...roomIds.in, ...contractIds.in, ...billIds.in, ...approvalIds.in, ...flowIds.in] };
        await tx.domainOutboxEvent.deleteMany({ where: { aggregateId: fixtureEntityIds } });
        await tx.auditTodoAlert.deleteMany({
          where: { entityType: 'FinanceFlowRecord', entityId: flowIds, alertType: 'FLOW_REVERSED' },
        });
        await tx.financeFlowRecord.deleteMany({ where: { reversedFromFlowId: flowIds } });
        await tx.financeFlowRecord.deleteMany({ where: { id: flowIds } });
        await tx.financeFlowAllocation.deleteMany({ where: { billId: billIds } });
        await tx.auditTodoAlert.deleteMany({ where: { entityType: 'FinanceBill', entityId: billIds, alertType: 'BILL_AMOUNT_MODIFIED' } });
        await tx.financeBill.deleteMany({ where: { id: billIds } });
        await tx.room.updateMany({ where: { id: roomIds }, data: { activeContractId: null } });
        await tx.contractTreaty.deleteMany({ where: { id: contractIds } });
        await tx.room.deleteMany({ where: { id: roomIds } });
        await tx.housing.deleteMany({ where: { id: { in: housingIds } } });
      });
    });

    function createRoom(code: string, leaseState: 'RESERVED' | 'VACANT' = 'VACANT') {
      return prisma.withTenant(companyId, (tx) => tx.room.create({
        data: { companyId, storeId: storeA, housingId: housingA, businessType: 'WHOLE',
          houseCode: `${tag}-${code}`, roomNumber: code, pricingAmount: '2800.00', leaseState },
      }));
    }

    async function createCouponRoom(code: string) {
      const room = await createRoom(code);
      couponFixtures.push({ roomId: room.id });
      return room;
    }

    function createCouponContract(roomId: string, code: string, housingId = housingA, storeId = storeA) {
      return prisma.withTenant(companyId, async (tx) => {
        const contract = await tx.contractTreaty.create({
          data: {
            companyId, storeId, housingId, roomId, contractNo: `${tag}-${code}-CONTRACT`,
            businessType: 'WHOLE', rentType: 'TENANT_RECEIVABLE', contractType: 'PAPER_ARCHIVE',
            contractStatus: 'ACTIVE', signStatus: 'SIGNED', signedAt: new Date(),
            propertyAddressSnapshot: '审核验证小区 1栋101', houseCodeSnapshot: `${tag}-${code}`,
            counterpartyNameSnapshot: '测试-勿用 抵券租客', counterpartyPhoneEncrypted: encryptPii('13900000000'),
            counterpartyPhoneHash: hmacBlindIndex('13900000000'), counterpartyPhoneMasked: '139****0000',
            contractStart: new Date('2032-01-01'), contractEnd: new Date('2034-12-31'), rentPrice: '100.00',
          },
        });
        await tx.room.update({ where: { id: roomId }, data: { activeContractId: contract.id, leaseState: 'LEASED' } });
        return contract.id;
      });
    }

    function createLegacyDuplicate(approvalId: string) {
      return prisma.withTenant(companyId, async (tx) => {
        const approval = await tx.approvalInstance.findUniqueOrThrow({ where: { id: approvalId } });
        return tx.approvalInstance.create({
          data: {
            companyId, storeId: storeA, approvalNo: `${tag}-legacy-${approval.bizScene}-${randomUUID().slice(0, 8)}`,
            bizScene: approval.bizScene, bizEntityType: approval.bizEntityType, bizEntityId: approval.bizEntityId,
            requiredAuthCode: approval.requiredAuthCode, applicantMemberId: approval.applicantMemberId,
            payloadSnapshot: approval.payloadSnapshot as Prisma.InputJsonValue,
          },
        });
      });
    }

    function decide(approvalId: string, decision: 'APPROVE' | 'REJECT' = 'APPROVE') {
      return request('POST', `/approvals/${approvalId}/decision`, { version: 1, decision });
    }

    it('同一账单的两张 10 元券并发通过，欠款从 100 元减到 80 元', async () => {
      const room = await createCouponRoom('COUPON-DUP');
      const contractId = await createCouponContract(room.id, 'COUPON-DUP');
      const bill = await prisma.withTenant(companyId, async (tx) => {
        const subject = await tx.feeSubject.findFirstOrThrow({ where: { groupCode: '121', subjectCode: 'rent' } });
        const tradeDate = new Date('2032-05-01');
        return tx.financeBill.create({
          data: {
            companyId, storeId: storeA, housingId: housingA, roomId: room.id, contractId, billCode: `${tag}-COUPON`,
            sourceType: 'MANUAL_ENTRY', tradeDirection: 'RECEIVABLE', counterpartyType: 'TENANT',
            counterpartyName: '测试-勿用代金券', tradeDate, receivableAmount: '100.00', debtAmount: '100.00',
            items: { create: {
              companyId, billItemCode: `${tag}-COUPON-1`, feeSubjectId: subject.id, level1Code: subject.groupCode,
              level2Code: subject.subjectCode, tradeDirection: 'RECEIVABLE', itemTradeDate: tradeDate, amount: '100.00',
            } },
          },
        });
      });
      const first = await request('POST', `/rooms/${room.id}/coupons`, {
        billId: bill.id, couponName: '测试-勿用代金券一', couponType: 'CASH', amount: '10.00',
      });
      const second = await request('POST', `/rooms/${room.id}/coupons`, {
        billId: bill.id, couponName: '测试-勿用代金券二', couponType: 'CASH', amount: '10.00',
      });
      expect([first.status, second.status]).toEqual([200, 200]);
      expect(first.body.data.approvalId).not.toBe(second.body.data.approvalId);

      let notifyRead!: () => void;
      let releaseFirst!: () => void;
      const firstRead = new Promise<void>((resolve) => { notifyRead = resolve; });
      const competingWrite = new Promise<void>((resolve) => { releaseFirst = resolve; });
      let billReads = 0;
      let lockAttempts = 0;
      const withTenant = prisma.withTenant.bind(prisma);
      // 第一笔读到余额后先停住，等第二笔抵扣开始争用账单。旧实现会在此读到同一个旧余额。
      const observer = vi.spyOn(prisma, 'withTenant').mockImplementation((id, work) => withTenant(id, (tx) => {
        const bills = new Proxy(tx.financeBill, {
          get(delegate, key, receiver) {
            if (key !== 'findFirst') return Reflect.get(delegate, key, receiver);
            return async (args: Prisma.FinanceBillFindFirstArgs) => {
              const row = await delegate.findFirst(args);
              if (args.where?.id === bill.id && args.include?.items) {
                billReads += 1;
                if (billReads === 1) {
                  notifyRead();
                  await competingWrite;
                } else {
                  releaseFirst();
                }
              }
              return row;
            };
          },
        });
        return work(new Proxy(tx, {
          get(target, key, receiver) {
            if (key === 'financeBill') return bills;
            if (key === '$executeRaw') {
              return (sql: TemplateStringsArray, ...values: unknown[]) => {
                if (sql.join('').includes('pg_advisory_xact_lock') && values[0] === bill.id && ++lockAttempts === 2) {
                  releaseFirst();
                }
                return target.$executeRaw(sql, ...values);
              };
            }
            return Reflect.get(target, key, receiver);
          },
        }));
      }));

      const firstDecision = decide(first.body.data.approvalId);
      try {
        await Promise.race([firstRead, firstDecision]);
        expect(billReads).toBe(1);
        const secondDecision = decide(second.body.data.approvalId).finally(releaseFirst);
        const decisions = await Promise.all([firstDecision, secondDecision]);
        expect(decisions.map((res) => res.status)).toEqual([200, 200]);
        expect(decisions.map((res) => res.body.data.auditStatus)).toEqual(['APPROVED', 'APPROVED']);
        expect(billReads).toBe(2);
      } finally {
        releaseFirst();
        observer.mockRestore();
      }

      const bills = await prisma.withTenant(companyId, (tx) => tx.financeBill.findMany({
        where: { roomId: room.id }, include: { items: true },
      }));
      expect(bills.map(({ id }) => id)).toEqual([bill.id]);
      expect(bills[0].receivableAmount.toFixed(2)).toBe('80.00');
      expect(bills[0].debtAmount.toFixed(2)).toBe('80.00');
      expect(bills[0].items).toHaveLength(1);
      expect(bills[0].items[0].couponMoney.toFixed(2)).toBe('20.00');
    });

    function createOrder(roomId: string) {
      return prisma.withTenant(companyId, (tx) => tx.repairWorkOrder.create({
        data: { companyId, storeId: storeA, roomId, orderNo: `${tag}-${randomUUID().slice(0, 8)}`,
          description: '测试-勿用挂账', responsibility: 'TENANT', collectCost: '100.00' },
      }));
    }

    async function submitPosting(orderId: string, version: number) {
      const res = await request('POST', `/work-orders/${orderId}/post-to-finance`, { version });
      expect(res.status).toBe(200);
      return res.body.data.approvalId as string;
    }

    function latch() {
      let open!: () => void;
      const promise = new Promise<void>((resolve) => { open = resolve; });
      return { open, promise };
    }

    async function createCouponBill(code: string) {
      const room = await createCouponRoom(code);
      const contractId = await createCouponContract(room.id, code);
      const bill = await prisma.withTenant(companyId, async (tx) => {
        const subject = await tx.feeSubject.findFirstOrThrow({ where: { groupCode: '121', subjectCode: 'rent' } });
        const tradeDate = new Date('2032-06-01');
        return tx.financeBill.create({ data: {
          companyId, storeId: storeA, housingId: housingA, roomId: room.id, contractId, billCode: `${tag}-${code}`,
          sourceType: 'MANUAL_ENTRY', tradeDirection: 'RECEIVABLE', counterpartyName: '收款测试', counterpartyType: 'TENANT',
          tradeDate, receivableAmount: '100.00', debtAmount: '100.00',
          items: { create: {
            companyId, billItemCode: `${tag}-${code}-1`, feeSubjectId: subject.id, level1Code: subject.groupCode,
            level2Code: subject.subjectCode, tradeDirection: 'RECEIVABLE', itemTradeDate: tradeDate, amount: '100.00',
          } },
        } });
      });
      const coupon = await request('POST', `/rooms/${room.id}/coupons`, {
        billId: bill.id, couponName: '十元券', couponType: 'CASH', amount: '10.00',
      });
      expect(coupon.status).toBe(200);
      return { bill, couponId: coupon.body.data.approvalId as string };
    }

    // 第一笔事务读到余额后暂停。第二笔争到同一把锁，或在没有锁的旧实现中写完，才放行第一笔。
    async function overlapBillWrites<T, U>(billId: string, first: () => Promise<T>, second: () => Promise<U>) {
      const read = latch();
      const resume = latch();
      let paused = false;
      let lockAttempts = 0;
      const withTenant = prisma.withTenant.bind(prisma);
      const spy = vi.spyOn(prisma, 'withTenant').mockImplementation((id, work) => withTenant(id, (tx) => {
        const bills = new Proxy(tx.financeBill, {
          get(target, key, receiver) {
            if (key !== 'findFirst') return Reflect.get(target, key, receiver);
            return async (args: Prisma.FinanceBillFindFirstArgs) => {
              const bill = await target.findFirst(args);
              if (!paused && bill?.id === billId && args.include?.items) {
                paused = true;
                read.open();
                await resume.promise;
              }
              return bill;
            };
          },
        });
        return work(new Proxy(tx, {
          get(target, key, receiver) {
            if (key === 'financeBill') return bills;
            if (key !== '$executeRaw') return Reflect.get(target, key, receiver);
            return (sql: TemplateStringsArray, ...values: unknown[]) => {
              if (sql.join('').includes('pg_advisory_xact_lock') && values[0] === billId && ++lockAttempts === 2) resume.open();
              return target.$executeRaw(sql, ...values);
            };
          },
        }));
      }));
      try {
        const started = first();
        await Promise.race([read.promise, started]);
        expect(paused).toBe(true);
        return await Promise.all([started, second().finally(resume.open)]);
      } finally {
        resume.open();
        spy.mockRestore();
      }
    }

    const payment = {
      tradeAmount: '30.00', paymentMethodCode: 'cash', evidencePictureUrls: ['https://example.invalid/receipt'],
      transactionAt: '2032-06-01T12:00:00.000Z',
    };

    it.each(['settle', 'no-flow', 'batch'] as const)('10 元券与 %s 并发不会覆盖账单余额和明细', async (entry) => {
      const { bill, couponId } = await createCouponBill(`C-${entry}`);
      const coupon = () => decide(couponId);
      const tenant = await resolveTenantFromBearer(prisma, `Bearer ${adminToken}`, randomUUID());
      expect(tenant?.companyId).toBe(companyId);
      if (entry === 'settle') {
        const [settled, approved] = await overlapBillWrites(bill.id, () => request('POST', `/finance/bills/${bill.id}/settle`, {
          ...payment, version: bill.version,
        }), coupon);
        expect([settled.status, approved.status]).toEqual([200, 200]);
      } else if (entry === 'no-flow') {
        const [approved, settled] = await overlapBillWrites(bill.id, coupon,
          () => app.get(FinanceService).markBillReceivedWithoutFlow(tenant!, bill.id, '30.00'));
        expect(approved.status).toBe(200);
        expect(settled.debtAmount).toBe('60.00');
      } else {
        const [approved, settled] = await overlapBillWrites(bill.id, coupon, () => request('POST', '/finance/bills/batch-settle', {
          billIds: [bill.id], paymentMethodCode: payment.paymentMethodCode, transactionAt: payment.transactionAt,
        }));
        expect([approved.status, settled.status]).toEqual([200, 200]);
        expect(settled.body.data.settledCount).toBe(1);
      }
      const saved = await prisma.withTenant(companyId, (tx) => tx.financeBill.findUniqueOrThrow({
        where: { id: bill.id }, include: { items: true, flowAllocations: { include: { flow: true } } },
      }));
      const received = entry === 'batch' ? '90.00' : '30.00';
      expect(saved.receivableAmount.toFixed(2)).toBe('90.00');
      expect(saved.realAmount.toFixed(2)).toBe(received);
      expect(saved.debtAmount.toFixed(2)).toBe(entry === 'batch' ? '0.00' : '60.00');
      expect(saved.items.map((item) => [item.couponMoney.toFixed(2), item.realAmount.toFixed(2)])).toEqual([['10.00', received]]);
      expect(saved.flowAllocations.map((al) => [al.allocatedAmount.toFixed(2), al.flow.tradeAmount.toFixed(2)]))
        .toEqual(entry === 'no-flow' ? [] : [[received, received]]);
    });

    it('收款写回遇到账单版本冲突时，已写的流水、分摊和明细整笔回滚', async () => {
      const { bill } = await createCouponBill('C-CONFLICT');
      const key = randomUUID();
      const tenant = await resolveTenantFromBearer(prisma, `Bearer ${adminToken}`, randomUUID());
      const [result] = await overlapBillWrites(bill.id, () => app.get(FinanceService)
        .settleBill(tenant!, bill.id, key, { ...payment, version: bill.version })
        .catch((error) => error.getResponse()), () => prisma.withTenant(companyId, (tx) => tx.financeBill.update({
          where: { id: bill.id }, data: { version: { increment: 1 } },
        })));
      expect(result).toMatchObject({ code: 'VERSION_CONFLICT' });
      const saved = await prisma.withTenant(companyId, async (tx) => ({
        bill: await tx.financeBill.findUniqueOrThrow({ where: { id: bill.id }, include: { items: true, flowAllocations: true } }),
        flows: await tx.financeFlowRecord.count({ where: { idempotencyKey: key } }),
      }));
      expect(saved.flows).toBe(0);
      expect(saved.bill.flowAllocations).toHaveLength(0);
      expect(saved.bill.items.map((item) => item.realAmount.toFixed(2))).toEqual(['0.00']);
      expect(saved.bill.realAmount.toFixed(2)).toBe('0.00');
      expect(saved.bill.debtAmount.toFixed(2)).toBe('100.00');
    });

    it.each(['single', 'batch'] as const)('%s 删除先读待挂账工单，审批随后入账，实际删除保留已关联的工单', async (mode) => {
      const room = await createRoom(`DELETE-${mode}`);
      const order = await createOrder(room.id);
      const approvalId = await submitPosting(order.id, order.version);
      const duplicate = await createLegacyDuplicate(approvalId);
      const other = await createOrder(room.id);
      const otherApproval = await submitPosting(other.id, other.version);
      const read = latch();
      const resume = latch();
      let paused = false;
      const withTenant = prisma.withTenant.bind(prisma);
      const spy = vi.spyOn(prisma, 'withTenant').mockImplementation((id, work) => withTenant(id, (tx) => {
        const orders = new Proxy(tx.repairWorkOrder, {
          get(target, key, receiver) {
            const method = Reflect.get(target, key, receiver);
            if (key !== (mode === 'single' ? 'findFirst' : 'findMany')) return method;
            return async (...args: unknown[]) => {
              const result = await Reflect.apply(method, target, args);
              if (!paused) {
                paused = true;
                read.open();
                await resume.promise;
              }
              return result;
            };
          },
        });
        return work(new Proxy(tx, {
          get: (target, key, receiver) => key === 'repairWorkOrder' ? orders : Reflect.get(target, key, receiver),
        }));
      }));
      try {
        const deleting = mode === 'single' ? request('DELETE', `/work-orders/${order.id}`)
          : request('POST', '/work-orders/batch-delete', { orderIds: [order.id, other.id] });
        await Promise.race([deleting, read.promise]);
        expect(paused).toBe(true);
        const approved = await decide(approvalId);
        expect(approved.status).toBe(200);
        resume.open();
        const deleted = await deleting;
        expect(deleted.status).toBe(mode === 'single' ? 409 : 200);
        if (mode === 'batch') expect(deleted.body.data).toEqual({ deletedCount: 1, skippedPostedCount: 1 });
      } finally {
        resume.open();
        spy.mockRestore();
      }
      const saved = await prisma.withTenant(companyId, async (tx) => ({
        order: await tx.repairWorkOrder.findUniqueOrThrow({ where: { id: order.id } }),
        bills: await tx.financeBill.findMany({ where: { roomId: room.id, sourceType: 'WORK_ORDER' } }),
        duplicate: await tx.approvalInstance.findUniqueOrThrow({ where: { id: duplicate.id } }),
        other: await tx.approvalInstance.findUniqueOrThrow({ where: { id: otherApproval } }),
      }));
      expect(saved.bills).toHaveLength(1);
      expect(saved.bills[0].workOrderId).toBe(order.id);
      expect(saved.bills[0].receivableAmount.toFixed(2)).toBe('100.00');
      expect(saved.order).toMatchObject({
        deletedAt: null, creditPostStatus: 'POSTED', orderStatus: 'POSTED_TO_FINANCE', financeBillId: saved.bills[0].id,
      });
      expect(saved.duplicate.auditStatus).toBe('PENDING');
      expect(saved.other.auditStatus).toBe(mode === 'single' ? 'PENDING' : 'CANCELLED');
    });
  async function createMultiItemCouponBill(code: string) {
      const room = await createCouponRoom(code);
      const contractId = await createCouponContract(room.id, code);
      const bill = await prisma.withTenant(companyId, async (tx) => {
        const subject = await tx.feeSubject.findFirstOrThrow({ where: { groupCode: '121', subjectCode: 'rent' } });
        const tradeDate = new Date('2033-02-01');
        return tx.financeBill.create({
          data: {
            companyId, storeId: storeA, housingId: housingA, roomId: room.id, contractId, billCode: `${tag}-${code}`,
            sourceType: 'MANUAL_ENTRY', tradeDirection: 'RECEIVABLE', counterpartyName: '测试-勿用 抵券分摊',
            counterpartyType: 'TENANT', tradeDate, receivableAmount: '100.00', realAmount: '0.00', debtAmount: '100.00',
            items: {
              create: [
                {
                 companyId, billItemCode: `${tag}-${code}-1`, feeSubjectId: subject.id, level1Code: subject.groupCode,
                  level2Code: subject.subjectCode, tradeDirection: 'RECEIVABLE', itemTradeDate: tradeDate, amount: '50.00',
                  // 批券按创建时间抵扣，显式区分两行，避免同一事务的默认时间并列。
                  createdAt: tradeDate,
                },
                {
                  companyId, billItemCode: `${tag}-${code}-2`, feeSubjectId: subject.id, level1Code: subject.groupCode,
                  level2Code: subject.subjectCode, tradeDirection: 'RECEIVABLE', itemTradeDate: tradeDate, amount: '50.00',
                  createdAt: new Date(tradeDate.getTime() + 1),
                },
              ],
            },
          },
        });
      });
      const coupon = await request('POST', `/rooms/${room.id}/coupons`, {
        billId: bill.id, couponName: `${code}-十元券`, couponType: 'CASH', amount: '10.00',
      });
      expect(coupon.status).toBe(200);
      return { bill, couponId: coupon.body.data.approvalId as string };
    }

    function loadBillWithItems(billId: string) {
      return prisma.withTenant(companyId, (tx) => tx.financeBill.findUniqueOrThrow({
        where: { id: billId },
        include: { items: { orderBy: { createdAt: 'asc' } }, flowAllocations: true },
      }));
    }

    it('抵券后多行明细原额与账单应收一致', async () => {
      const { bill, couponId } = await createMultiItemCouponBill('COUPON-AMOUNT-MULTI');
      expect((await decide(couponId)).status).toBe(200);
      const saved = await loadBillWithItems(bill.id);
      expect(saved.receivableAmount.toFixed(2)).toBe('90.00');
      expect(saved.debtAmount.toFixed(2)).toBe('90.00');
      expect(saved.realAmount.toFixed(2)).toBe('0.00');
      expect(saved.items.map((item) => item.amount.toFixed(2))).toEqual(['40.00', '50.00']);
      expect(saved.items.map((item) => item.couponMoney.toFixed(2))).toEqual(['10.00', '0.00']);
      expect(saved.items.reduce((sum, item) => sum + Number(item.amount), 0).toFixed(2)).toBe('90.00');
    });

    it('抵券后单行明细原额等于账单应收', async () => {
      const { bill, couponId } = await createCouponBill('C-AMOUNT-SINGLE');
      expect((await decide(couponId)).status).toBe(200);
      const saved = await loadBillWithItems(bill.id);
      expect(saved.receivableAmount.toFixed(2)).toBe('90.00');
      expect(saved.debtAmount.toFixed(2)).toBe('90.00');
      expect(saved.items).toHaveLength(1);
      expect(saved.items[0].amount.toFixed(2)).toBe('90.00');
      expect(saved.items[0].couponMoney.toFixed(2)).toBe('10.00');
    });

    it('足额无手续费收款后余额汇总实收等于实收，不再重复减券', async () => {
      const { bill, couponId } = await createCouponBill('C-SUM');
      expect((await decide(couponId)).status).toBe(200);
      const afterCoupon = await loadBillWithItems(bill.id);
      const settled = await request('POST', `/finance/bills/${bill.id}/settle`, {
        paymentMethodCode: 'cash', tradeAmount: '90.00',
        evidencePictureUrls: ['https://example.invalid/receipt'],
        transactionAt: '2033-03-01T12:00:00.000Z', version: afterCoupon.version,
      });
      expect(settled.status).toBe(200);
      const saved = await loadBillWithItems(bill.id);
      expect(saved.realAmount.toFixed(2)).toBe('90.00');
      expect(saved.debtAmount.toFixed(2)).toBe('0.00');
      expect(saved.billStatus).toBe('SETTLED');
      expect(saved.items[0].amount.toFixed(2)).toBe('90.00');
      expect(saved.items[0].realAmount.toFixed(2)).toBe('90.00');

      const summary = await request(
        'GET',
        `/finance/bills/balance-summary?keyword=${encodeURIComponent(bill.billCode)}`,
      );
      expect(summary.status).toBe(200);
      expect(summary.body.data.income.receivable).toBe('90.00');
      expect(summary.body.data.income.coupon).toBe('10.00');
      expect(summary.body.data.income.received).toBe('90.00');
      expect(summary.body.data.income.pendingRecv).toBe('0.00');
      expect(summary.body.data.income.serviceFee).toBe('0.00');
      expect(summary.body.data.income.summaryReceived).toBe('90.00');
    });

    it.each(['settle', 'batch'] as const)('抵券后 %s 按扣券后应收分摊为 40/50', async (entry) => {
      const { bill, couponId } = await createMultiItemCouponBill(`COUPON-ALLOC-${entry}`);
      expect((await decide(couponId)).status).toBe(200);
      const afterCoupon = await loadBillWithItems(bill.id);
      expect(afterCoupon.items.map((item) => item.amount.toFixed(2))).toEqual(['40.00', '50.00']);

      if (entry === 'settle') {
        const settled = await request('POST', `/finance/bills/${bill.id}/settle`, {
          paymentMethodCode: 'cash', tradeAmount: '90.00',
          evidencePictureUrls: ['https://example.invalid/receipt'],
          transactionAt: '2033-03-02T12:00:00.000Z', version: afterCoupon.version,
        });
        expect(settled.status).toBe(200);
      } else {
        const settled = await request('POST', '/finance/bills/batch-settle', {
          billIds: [bill.id], paymentMethodCode: 'cash', transactionAt: '2033-03-02T12:00:00.000Z',
        });
        expect(settled.status).toBe(200);
        expect(settled.body.data.settledCount).toBe(1);
      }

      const saved = await loadBillWithItems(bill.id);
      expect(saved.realAmount.toFixed(2)).toBe('90.00');
      expect(saved.debtAmount.toFixed(2)).toBe('0.00');
      expect(saved.billStatus).toBe('SETTLED');
      expect(saved.items.map((item) => item.realAmount.toFixed(2))).toEqual(['40.00', '50.00']);
      expect(saved.items.map((item) => saved.flowAllocations
        .filter((allocation) => allocation.billItemId === item.id)
        .reduce((sum, allocation) => sum + Number(allocation.allocatedAmount), 0)
        .toFixed(2))).toEqual(['40.00', '50.00']);
    });

    it('手工建账明细原额未扣券时，收款分摊仍按扣券后应收计算', async () => {
      const room = await createCouponRoom('COUPON-ALLOC-GROSS');
      const bill = await prisma.withTenant(companyId, async (tx) => {
        const subject = await tx.feeSubject.findFirstOrThrow({ where: { groupCode: '121', subjectCode: 'rent' } });
        const tradeDate = new Date('2033-02-01');
        return tx.financeBill.create({
          data: {
            companyId, storeId: storeA, housingId: housingA, roomId: room.id, billCode: `${tag}-COUPON-ALLOC-GROSS`,
            sourceType: 'MANUAL_ENTRY', tradeDirection: 'RECEIVABLE', counterpartyName: '测试-勿用 抵券分摊原额',
            counterpartyType: 'TENANT', tradeDate, receivableAmount: '90.00', realAmount: '0.00', debtAmount: '90.00',
            items: {
              create: [
                {
                  companyId, billItemCode: `${tag}-COUPON-ALLOC-GROSS-1`, feeSubjectId: subject.id, level1Code: subject.groupCode,
                  level2Code: subject.subjectCode, tradeDirection: 'RECEIVABLE', itemTradeDate: tradeDate,
                  amount: '50.00', couponMoney: '10.00', createdAt: tradeDate,
                },
                {
                  companyId, billItemCode: `${tag}-COUPON-ALLOC-GROSS-2`, feeSubjectId: subject.id, level1Code: subject.groupCode,
                  level2Code: subject.subjectCode, tradeDirection: 'RECEIVABLE', itemTradeDate: tradeDate, amount: '50.00',
                  createdAt: new Date(tradeDate.getTime() + 1),
                },
              ],
            },
          },
        });
      });
      const settled = await request('POST', `/finance/bills/${bill.id}/settle`, {
        paymentMethodCode: 'cash', tradeAmount: '90.00',
        evidencePictureUrls: ['https://example.invalid/receipt'],
        transactionAt: '2033-03-02T12:00:00.000Z', version: bill.version,
      });
      expect(settled.status).toBe(200);
      const saved = await loadBillWithItems(bill.id);
      expect(saved.realAmount.toFixed(2)).toBe('90.00');
      expect(saved.debtAmount.toFixed(2)).toBe('0.00');
      expect(saved.items.map((item) => item.realAmount.toFixed(2))).toEqual(['40.00', '50.00']);
      expect(saved.items.map((item) => saved.flowAllocations
        .filter((allocation) => allocation.billItemId === item.id)
        .reduce((sum, allocation) => sum + Number(allocation.allocatedAmount), 0)
        .toFixed(2))).toEqual(['40.00', '50.00']);
    });

  async function createCouponOnlyBill(
      code: string,
      extra?: { roomId?: string; housingId?: string; storeId?: string; contractId?: string },
    ) {
      let roomId = extra?.roomId;
      if (!roomId) {
        const room = await createCouponRoom(code);
        roomId = room.id;
      }
      const storeId = extra?.storeId ?? storeA;
      const housingId = extra?.housingId ?? housingA;
      const contractId = extra?.contractId ?? await createCouponContract(roomId, code, housingId, storeId);
      const bill = await prisma.withTenant(companyId, async (tx) => {
        const subject = await tx.feeSubject.findFirstOrThrow({ where: { groupCode: '121', subjectCode: 'rent' } });
        const tradeDate = new Date('2034-01-01');
        return tx.financeBill.create({
          data: {
            companyId, storeId, housingId, roomId, contractId,
            billCode: `${tag}-${code}`, sourceType: 'CONTRACT_CYCLE', tradeDirection: 'RECEIVABLE',
            counterpartyType: 'TENANT', counterpartyName: '测试-勿用 券写回复核',
            tradeDate, receivableAmount: '100.00', realAmount: '0.00', debtAmount: '100.00',
            items: {
              create: {
                companyId, billItemCode: `${tag}-${code}-1`, feeSubjectId: subject.id,
                level1Code: subject.groupCode, level2Code: subject.subjectCode,
                tradeDirection: 'RECEIVABLE', itemTradeDate: tradeDate, amount: '100.00',
              },
            },
          },
        });
      });
      return { bill, roomId, housingId, storeId };
    }

    async function approveCouponForBill(roomId: string, billId: string, couponName: string) {
      const coupon = await request('POST', `/rooms/${roomId}/coupons`, {
        billId, couponName, couponType: 'CASH', amount: '10.00',
      });
      expect(coupon.status).toBe(200);
      return coupon.body.data.approvalId as string;
    }

    async function registerAndSignCouponTenant(roomId: string, name: string, overrides?: Record<string, unknown>) {
      const registered = await request('POST', '/contracts/register-tenant', {
        ...buildRegisterTenantPayload({ housingId: housingA, roomId, name }),
        leaseStarttime: '2026-11-01', leaseEndtime: '2027-10-31',
        leasePrice: '100.00', depositMoney: '0.00', generateAllStageBills: false,
        ...overrides,
      });
      expect(registered.status, JSON.stringify(registered.body)).toBe(201);
      const signed = await request('POST', `/contracts/${registered.body.data.id}/sign`, {
        signMode: 'PAPER_UPLOAD', paperFileUrls: ['https://example.invalid/contract.pdf'],
      });
      expect(signed.status, JSON.stringify(signed.body)).toBe(200);
      return signed.body.data as { id: string; version: number };
    }

    function loadFirstRentBill(contractId: string) {
      return prisma.withTenant(companyId, (tx) => tx.financeBill.findFirstOrThrow({
        where: { contractId, sourceType: 'CONTRACT_CYCLE', billTerm: { startsWith: '1/' } },
        include: { items: true },
      }));
    }

    async function expectCouponConflict(approvalId: string, message: string) {
      const decision = await decide(approvalId);
      expect(decision.status).toBe(409);
      expect(decision.body.error.message).toContain(message);
      const approval = await request('GET', `/approvals/${approvalId}`);
      expect(approval.status).toBe(200);
      expect(approval.body.data).toMatchObject({ auditStatus: 'PENDING', version: 1, steps: [] });
    }

    function setContractGates(overrides: Prisma.JsonObject) {
      return prisma.withTenant(companyId, async (tx) => {
        const { rulePayload } = await tx.businessRuleConfig.findUniqueOrThrow({ where: gateWhere });
        await tx.businessRuleConfig.update({
          where: gateWhere,
          data: { rulePayload: { ...(rulePayload as Prisma.JsonObject), ...overrides } },
        });
        return rulePayload as Prisma.InputJsonValue;
      });
    }

    type CheckoutTrial = {
      previewBillLineKeys: string;
      settlement: { refundLines: TenantCheckoutSettlementLine[]; deductLines: TenantCheckoutSettlementLine[] };
    };

    async function checkoutTrial(route: string, date: string): Promise<CheckoutTrial> {
      const preview = await request('GET', `${route}/checkout-preview?actualCheckoutDate=${date}&checkoutNature=NORMAL`);
      expect(preview.status).toBe(200);
      expect(typeof preview.body.data.previewBillLineKeys).toBe('string');
      return preview.body.data;
    }

    function submitTrial(route: string, date: string, version: number, name: string, trial: CheckoutTrial) {
      const query = new URLSearchParams({ previewBillLineKeys: trial.previewBillLineKeys });
      return request('POST', `${route}/checkout?${query}`, {
        actualCheckoutDate: date, checkoutTypeCode: 'normal_expire', checkoutNature: 'NORMAL', version,
        settlementRefundLines: trial.settlement.refundLines, settlementDeductLines: trial.settlement.deductLines,
        refundAccountName: name, refundBankName: '中国工商银行', refundAccountNo: null,
      });
    }

    it('试算后批券，回传旧欠款行被 409 拒绝；重新试算并批准退房只开 90 元应收', async () => {
      const room = await createCouponRoom('COUPON-STALE');
      const previousGates = await setContractGates({ tenantCheckout: true });
      try {
        const name = '测试-勿用 试算后批券';
        const date = '2026-11-30';
        const contract = await registerAndSignCouponTenant(room.id, name, {
          leaseEndtime: date, limitYear: 0, limitMonth: 1,
        });
        const bill = await loadFirstRentBill(contract.id);
        const couponId = await approveCouponForBill(room.id, bill.id, '试算前待审十元券');
        expect((await request('GET', `/approvals/${couponId}`)).body.data.auditStatus).toBe('PENDING');

        const route = `/contracts/${contract.id}`;
        const stale = await checkoutTrial(route, date);
        expect(stale.settlement).toMatchObject({
          refundLines: [], deductLines: [{ key: 'unpaid_debt', amount: '100.00', manuallyEdited: false }],
        });
        expect((await decide(couponId)).status).toBe(200);
        const discountedBill = await loadBillWithItems(bill.id);
        expect(discountedBill.debtAmount.toFixed(2)).toBe('90.00');

        const rejected = await submitTrial(route, date, contract.version, name, stale);
        expect(rejected.status).toBe(409);
        expect(rejected.body.error.message).toBe('欠款已变化，请重新试算后再提交退房');
        expect((await request('GET', route)).body.data).toMatchObject({ contractStatus: 'ACTIVE', version: contract.version });
        expect(await loadBillWithItems(bill.id)).toEqual(discountedBill);
        const approvalWhere = { bizEntityId: contract.id, bizScene: 'TENANT_CHECKOUT' } as const;
        expect(await prisma.withTenant(companyId, (tx) => tx.approvalInstance.count({ where: approvalWhere }))).toBe(0);

        const fresh = await checkoutTrial(route, date);
        expect(fresh.settlement.deductLines).toMatchObject([{ key: 'unpaid_debt', amount: '90.00', manuallyEdited: false }]);
        const accepted = await submitTrial(route, date, contract.version, name, fresh);
        expect(accepted.status).toBe(200);
        expect(accepted.body.data.contractStatus).toBe('CHECKING_OUT');
        const approval = await prisma.withTenant(companyId, (tx) => tx.approvalInstance.findFirstOrThrow({ where: approvalWhere }));
        expect(approval.payloadSnapshot).toMatchObject({ tenantV2Settlement: { netRefundOrCollect: '-90.00' } });
        expect((await decide(approval.id)).status).toBe(200);
        const settlements = await prisma.withTenant(companyId, (tx) => tx.financeBill.findMany({
          where: { contractId: contract.id, sourceType: 'CHECKOUT_SETTLEMENT' },
        }));
        expect(settlements).toHaveLength(1);
        expect(settlements[0].tradeDirection).toBe('RECEIVABLE');
        expect(settlements[0].receivableAmount.toFixed(2)).toBe('90.00');
        expect(settlements[0].debtAmount.toFixed(2)).toBe('90.00');
      } finally {
        await prisma.withTenant(companyId, (tx) => tx.businessRuleConfig.update({
          where: gateWhere, data: { rulePayload: previousGates },
        }));
      }
    });

    it.each([
      { label: '测试-勿用 批券后旧试算', code: '测试-勿用-I219-STALE', deposit: '95.00', approveAfterTrial: true, net: '5.00' },
      { label: '测试-勿用 清空加减项', code: '测试-勿用-I219-BLANK', deposit: '100.00', approveAfterTrial: false, net: '10.00' },
    ])('#219 $label：房源页核对的方向和净额与冻结一致', async ({ label, code, deposit, approveAfterTrial, net }) => {
      const room = await createCouponRoom(code);
      const previousGates = await setContractGates({ tenantCheckout: true });
      try {
        const date = '2026-11-30';
        const contract = await registerAndSignCouponTenant(room.id, label, {
          leaseEndtime: date, limitYear: 0, limitMonth: 1, depositMoney: deposit,
        });
        const depositBill = await prisma.withTenant(companyId, (tx) => tx.financeBill.findFirstOrThrow({
          where: { contractId: contract.id, sourceType: 'CONTRACT_CYCLE', billTerm: '押金' },
        }));
        const collected = await request('POST', `/finance/bills/${depositBill.id}/settle`, {
          ...payment, tradeAmount: deposit, transactionAt: `${date}T12:00:00.000Z`, version: depositBill.version,
        });
        expect(collected.status, JSON.stringify(collected.body)).toBe(200);
        const rentBill = await loadFirstRentBill(contract.id);
        const couponId = await approveCouponForBill(room.id, rentBill.id, '测试-勿用 十元券');
        const route = `/contracts/${contract.id}`;
        const approvalWhere = { bizEntityId: contract.id, bizScene: 'TENANT_CHECKOUT' } as const;
        const trial = async (adjustments: Array<{ label: string; direction: 'DEDUCT' | 'REFUND'; amount: string }>) => {
          const response = await request('POST', `${route}/checkout-preview`, { actualCheckoutDate: date, adjustments });
          expect(response.status, JSON.stringify(response.body)).toBe(200);
          return response.body.data as CheckoutTrial & { netRefundOrCollect: string; settlementDirection: string };
        };
        const submit = ({ previewBillLineKeys, settlement }: CheckoutTrial) => {
          const query = new URLSearchParams({ previewBillLineKeys });
          return request('POST', `${route}/checkout?${query}`, {
            actualCheckoutDate: date, checkoutTypeCode: 'normal_expire', version: contract.version, adjustments: [],
            settlementRefundLines: settlement.refundLines, settlementDeductLines: settlement.deductLines,
            refundAccountName: label, refundBankName: '中国工商银行', refundAccountNo: null,
          });
        };

        if (approveAfterTrial) {
          const stale = await trial([]);
          expect(stale).toMatchObject({
            netRefundOrCollect: '-5.00', settlementDirection: 'COLLECT_FROM_COUNTERPARTY',
            previewBillLineKeys: 'unpaid_debt,deposit',
            settlement: {
              refundLines: [{ key: 'deposit', amount: '95.00' }],
              deductLines: [{ key: 'unpaid_debt', amount: '100.00', manuallyEdited: false }],
            },
          });
          expect((await decide(couponId)).status).toBe(200);
          const rejected = await submit(stale);
          expect(rejected.status).toBe(409);
          expect(rejected.body.error.message).toBe('欠款已变化，请重新试算后再提交退房');
          expect((await request('GET', route)).body.data).toMatchObject({ contractStatus: 'ACTIVE', version: contract.version });
          await prisma.withTenant(companyId, async (tx) => {
            expect(await tx.approvalInstance.count({ where: approvalWhere })).toBe(0);
            expect(await tx.room.findUniqueOrThrow({ where: { id: room.id } })).toMatchObject({
              leaseState: 'LEASED', activeContractId: contract.id, treatCheckOut: false,
            });
          });
        } else {
          expect((await decide(couponId)).status).toBe(200);
          const fee = '测试-勿用 水电杂费';
          const withAdjustment = await trial([{ label: fee, direction: 'DEDUCT', amount: '50.00' }]);
          expect(withAdjustment).toMatchObject({
            netRefundOrCollect: '-40.00', settlementDirection: 'COLLECT_FROM_COUNTERPARTY',
            settlement: { deductLines: [
              { key: 'unpaid_debt', amount: '90.00' },
              { key: 'extra-deduct-0', feeName: fee, side: 'DEDUCT', amount: '50.00' },
            ] },
          });
        }

        // 费用名称被清空后，房源页试算和提交均传空调整项。
        const fresh = await trial([]);
        expect(fresh).toEqual(await checkoutTrial(route, date));
        expect(fresh).toMatchObject({
          netRefundOrCollect: net, settlementDirection: 'PAY_TO_COUNTERPARTY',
          settlement: {
            refundLines: [{ key: 'deposit', amount: deposit }],
            deductLines: [{ key: 'unpaid_debt', amount: '90.00' }],
          },
        });
        const accepted = await submit(fresh);
        expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
        expect(accepted.body.data.contractStatus).toBe('CHECKING_OUT');
        const approval = await prisma.withTenant(companyId, (tx) => tx.approvalInstance.findFirstOrThrow({ where: approvalWhere }));
        expect(approval.payloadSnapshot).toMatchObject({
          adjustments: [],
          netRefundOrCollect: net,
          tenantV2Settlement: {
            netRefundOrCollect: net,
            refundLines: [{ key: 'deposit', amount: deposit }],
            deductLines: [{ key: 'unpaid_debt', amount: '90.00' }],
          },
        });
        expect((await decide(approval.id)).status).toBe(200);
        const bills = await prisma.withTenant(companyId, (tx) => tx.financeBill.findMany({
          where: { contractId: contract.id, sourceType: 'CHECKOUT_SETTLEMENT' },
        }));
        expect(bills).toHaveLength(1);
        expect(bills[0].tradeDirection).toBe('PAYABLE');
        expect(bills[0].debtAmount.toFixed(2)).toBe(net);
      } finally {
        await prisma.withTenant(companyId, (tx) => tx.businessRuleConfig.update({
          where: gateWhere, data: { rulePayload: previousGates },
        }));
      }
    });

    async function createLegacyCheckoutFixture(businessType: 'WHOLE' | 'JOINT') {
      const date = '2034-01-01';
      const code = `测试-勿用-248-${randomUUID().slice(0, 8)}`;
      const name = '测试-勿用 旧版退房租客';
      const phone = '13900000000';
      const fixture = await prisma.withTenant(companyId, async (tx) => {
        const { communityId } = await tx.housing.findUniqueOrThrow({ where: { id: housingA } });
        const housing = await tx.housing.create({
          data: { companyId, storeId: storeA, communityId, businessType, houseCode: code, doorNumber: code },
        });
        const room = await tx.room.create({
          data: {
            companyId, storeId: storeA, housingId: housing.id, businessType, houseCode: `${code}-R`,
            roomNumber: code, pricingAmount: '100.00', leaseState: 'LEASED',
          },
        });
        const contract = await tx.contractTreaty.create({
          data: {
            companyId, storeId: storeA, housingId: housing.id, roomId: room.id, contractNo: code,
            businessType, rentType: 'TENANT_RECEIVABLE', contractType: 'PAPER_ARCHIVE',
            lifecycleVersion: 1, contractStatus: 'ACTIVE', signStatus: 'SIGNED', signedAt: new Date(date),
            propertyAddressSnapshot: code, houseCodeSnapshot: room.houseCode, counterpartyNameSnapshot: name,
            counterpartyPhoneEncrypted: encryptPii(phone), counterpartyPhoneHash: hmacBlindIndex(phone),
            counterpartyPhoneMasked: maskPhone(phone), contractStart: new Date(date), contractEnd: new Date('2034-12-31'),
            rentPrice: '100.00', depositMoney: '95.00',
          },
        });
        const roomVersion = await tx.room.update({
          where: { id: room.id }, data: { activeContractId: contract.id }, select: { version: true },
        });
        const subject = await tx.feeSubject.findFirstOrThrow({ where: { groupCode: '121', subjectCode: 'deposit' } });
        const deposit = await tx.financeBill.create({
          data: {
            companyId, storeId: storeA, housingId: housing.id, roomId: room.id, contractId: contract.id,
            billCode: `${code}-D`, sourceType: 'CONTRACT_CYCLE', billTerm: '押金', tradeDirection: 'RECEIVABLE',
            counterpartyType: 'TENANT', counterpartyName: name, tradeDate: new Date(date),
            receivableAmount: '95.00', realAmount: '0.00', debtAmount: '95.00',
            items: { create: {
              companyId, billItemCode: `${code}-D`, feeSubjectId: subject.id,
              level1Code: subject.groupCode, level2Code: subject.subjectCode,
              tradeDirection: 'RECEIVABLE', itemTradeDate: new Date(date), amount: '95.00',
            } },
          },
        });
        return { roomId: room.id, housingId: housing.id, contract, roomVersion: roomVersion.version, deposit };
      });
      couponFixtures.push(fixture);
      const { bill } = await createCouponOnlyBill(code, {
        ...fixture, contractId: fixture.contract.id,
      });
      const collected = await request('POST', `/finance/bills/${fixture.deposit.id}/settle`, {
        ...payment, tradeAmount: '95.00', transactionAt: `${date}T12:00:00.000Z`, version: fixture.deposit.version,
      });
      expect(collected.status, JSON.stringify(collected.body)).toBe(200);
      return { ...fixture, bill, date, name };
    }

    it.each([
      { businessType: 'WHOLE', audit: true, coupon: true, previewMethod: 'POST', payWhilePending: true },
      { businessType: 'JOINT', audit: true, coupon: true, previewMethod: 'GET', payWhilePending: true },
      { businessType: 'WHOLE', audit: true, coupon: true, previewMethod: 'POST', payWhilePending: false },
      { businessType: 'JOINT', audit: false, coupon: true, previewMethod: 'GET', payWhilePending: false },
      { businessType: 'WHOLE', audit: false, coupon: false, previewMethod: 'POST', payWhilePending: false },
    ] as const)('#248 $businessType 旧版合同（退房审批=$audit，试算后批券=$coupon，待审时核销=$payWhilePending）', async ({
      businessType, audit, coupon, previewMethod, payWhilePending,
    }) => {
      const { contract, roomId, roomVersion, bill, date, name } = await createLegacyCheckoutFixture(businessType);
      const previousGates = await setContractGates({ tenantCheckout: audit });
      const route = `/contracts/${contract.id}`;
      const approvalWhere = { bizEntityId: contract.id, bizScene: 'TENANT_CHECKOUT' } as const;
      const settlementWhere = { contractId: contract.id, sourceType: 'CHECKOUT_SETTLEMENT' } as const;
      async function trial() {
        const response = previewMethod === 'POST'
          ? await request('POST', `${route}/checkout-preview`, { actualCheckoutDate: date, adjustments: [] })
          : await request('GET', `${route}/checkout-preview?actualCheckoutDate=${date}`);
        expect(response.status, JSON.stringify(response.body)).toBe(200);
        expect(response.body.data.previewBillLineKeys).toMatch(/^[0-9a-f]{64}$/);
        expect(response.body.data).not.toHaveProperty('settlement');
        return response.body.data as { previewBillLineKeys: string; netRefundOrCollect: string };
      }
      function submit(previewBillLineKeys: string, version = contract.version) {
        const query = new URLSearchParams({ previewBillLineKeys });
        return request('POST', `${route}/checkout?${query}`, {
          actualCheckoutDate: date, checkoutTypeCode: 'normal_expire', version,
          adjustments: [], refundAccountName: name,
        });
      }
      try {
        let baseline = await trial();
        expect(baseline).toMatchObject({
          depositHeld: '95.00', unpaidBillsTotal: '100.00',
          netRefundOrCollect: '-5.00', settlementDirection: 'COLLECT_FROM_COUNTERPARTY',
        });
        if (coupon) {
          const couponId = await approveCouponForBill(roomId, bill.id, '测试-勿用 旧版退房十元券');
          expect((await decide(couponId)).status).toBe(200);
          const rejected = await submit(baseline.previewBillLineKeys);
          expect(rejected.status).toBe(409);
          expect(rejected.body.error).toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('请重新试算') });
          const detail = await request('GET', route);
          expect(detail.status).toBe(200);
          expect(detail.body.data).toMatchObject({ lifecycleVersion: 1, contractStatus: 'ACTIVE', version: contract.version });
          await prisma.withTenant(companyId, async (tx) => {
            expect(await tx.approvalInstance.count({ where: approvalWhere })).toBe(0);
            expect(await tx.financeBill.count({ where: settlementWhere })).toBe(0);
            expect(await tx.room.findUniqueOrThrow({ where: { id: roomId } })).toMatchObject({
              activeContractId: contract.id, leaseState: 'LEASED', treatCheckOut: false, version: roomVersion,
            });
          });
          const fresh = await trial();
          expect(fresh).toMatchObject({
            unpaidBillsTotal: '90.00', netRefundOrCollect: '5.00', settlementDirection: 'PAY_TO_COUNTERPARTY',
          });
          expect(fresh.previewBillLineKeys).not.toBe(baseline.previewBillLineKeys);
          baseline = fresh;
        }

        const accepted = await submit(baseline.previewBillLineKeys);
        expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
        expect(accepted.body.data.contractStatus).toBe(audit ? 'CHECKING_OUT' : 'SETTLED_CLOSED');
        if (audit) {
          const pendingWhere = { ...approvalWhere, auditStatus: 'PENDING' } as const;
          const approval = await prisma.withTenant(companyId, (tx) => tx.approvalInstance.findFirstOrThrow({ where: pendingWhere }));
          expect(approval.payloadSnapshot).toMatchObject({
            legacyTenantBillLineKeys: baseline.previewBillLineKeys,
            netRefundOrCollect: '5.00', preview: { netRefundOrCollect: '5.00', unpaidBillsTotal: '90.00', proratedRentAmount: '0.00' },
          });
          let approvalId = approval.id;
          if (payWhilePending) {
            const beforePayment = await loadBillWithItems(bill.id);
            const paid = await request('POST', `/finance/bills/${bill.id}/settle`, {
              ...payment, tradeAmount: '5.00', transactionAt: `${date}T12:00:00.000Z`, version: beforePayment.version,
            });
            expect(paid.status, JSON.stringify(paid.body)).toBe(200);
            expect((await loadBillWithItems(bill.id)).debtAmount.toFixed(2)).toBe('85.00');

            const blocked = await decide(approval.id);
            expect(blocked.status).toBe(409);
            expect(blocked.body.error).toMatchObject({
              code: 'CONFLICT', message: expect.stringContaining('请重新试算'),
            });
            const stillPending = await request('GET', `/approvals/${approval.id}`);
            expect(stillPending.status).toBe(200);
            expect(stillPending.body.data).toMatchObject({
              auditStatus: 'PENDING', version: approval.version, currentStepNo: approval.currentStepNo, decidedAt: null,
            });
            expect(stillPending.body.data.payloadSnapshot).not.toHaveProperty('legacyTenantBillLineKeys');
            expect(stillPending.body.data.steps).toHaveLength(0);
            const pendingContract = await request('GET', route);
            expect(pendingContract.status).toBe(200);
            expect(pendingContract.body.data).toMatchObject({
              contractStatus: 'CHECKING_OUT', version: accepted.body.data.version,
            });
            await prisma.withTenant(companyId, async (tx) => {
              expect(await tx.financeBill.count({ where: settlementWhere })).toBe(0);
              expect(await tx.room.findUniqueOrThrow({ where: { id: roomId } })).toMatchObject({
                activeContractId: contract.id, leaseState: 'LEASED', treatCheckOut: true, version: roomVersion + 1,
              });
            });

            expect((await decide(approval.id, 'REJECT')).status).toBe(200);
            const restored = await request('GET', route);
            expect(restored.status).toBe(200);
            expect(restored.body.data.contractStatus).toBe('ACTIVE');
            const fresh = await trial();
            expect(fresh).toMatchObject({
              unpaidBillsTotal: '85.00', netRefundOrCollect: '10.00', settlementDirection: 'PAY_TO_COUNTERPARTY',
            });
            expect(fresh.previewBillLineKeys).not.toBe(baseline.previewBillLineKeys);
            const resubmitted = await submit(fresh.previewBillLineKeys, restored.body.data.version);
            expect(resubmitted.status, JSON.stringify(resubmitted.body)).toBe(200);
            expect(resubmitted.body.data.contractStatus).toBe('CHECKING_OUT');
            const replacement = await prisma.withTenant(companyId, (tx) => tx.approvalInstance.findFirstOrThrow({ where: pendingWhere }));
            expect(replacement.id).not.toBe(approval.id);
            expect(replacement.payloadSnapshot).toMatchObject({
              legacyTenantBillLineKeys: fresh.previewBillLineKeys,
              netRefundOrCollect: '10.00', preview: { netRefundOrCollect: '10.00', unpaidBillsTotal: '85.00' },
            });
            approvalId = replacement.id;
          }
          expect((await decide(approvalId)).status).toBe(200);
          expect((await request('GET', route)).body.data.contractStatus).toBe('SETTLED_CLOSED');
        }
        const bills = await prisma.withTenant(companyId, (tx) => tx.financeBill.findMany({
          where: settlementWhere, include: { items: true },
        }));
        const direction = coupon ? 'PAYABLE' : 'RECEIVABLE';
        const amount = payWhilePending ? '10.00' : '5.00';
        expect(bills).toHaveLength(1);
        expect(bills[0].tradeDirection).toBe(direction);
        expect(bills[0].receivableAmount.toFixed(2)).toBe(amount);
        expect(bills[0].debtAmount.toFixed(2)).toBe(amount);
        expect(bills[0].items).toHaveLength(1);
        expect(bills[0].items[0].tradeDirection).toBe(direction);
        expect(bills[0].items[0].amount.toFixed(2)).toBe(amount);
      } finally {
        await prisma.withTenant(companyId, (tx) => tx.businessRuleConfig.update({
          where: gateWhere, data: { rulePayload: previousGates },
        }));
      }
    });

    async function approveDepositCheckout(code: string, refundAmount: string | null, net: string) {
      const room = await createCouponRoom(`CHECKOUT-REFUND-${code}`);
      const previousGates = await setContractGates({ tenantCheckout: true });
      try {
        const name = '测试-勿用 押金退房结算';
        const date = '2026-11-30';
        const contract = await registerAndSignCouponTenant(room.id, name, {
          leaseEndtime: date, limitYear: 0, limitMonth: 1, depositMoney: '100.00',
        });
        const depositBill = await prisma.withTenant(companyId, (tx) => tx.financeBill.findFirstOrThrow({
          where: { contractId: contract.id, sourceType: 'CONTRACT_CYCLE', billTerm: '押金' },
        }));
        const collected = await request('POST', `/finance/bills/${depositBill.id}/settle`, {
          ...payment, tradeAmount: '100.00', transactionAt: `${date}T12:00:00.000Z`, version: depositBill.version,
        });
        expect(collected.status, JSON.stringify(collected.body)).toBe(200);
        const rentBill = await loadFirstRentBill(contract.id);
        expect((await decide(await approveCouponForBill(room.id, rentBill.id, '退房前十元券'))).status).toBe(200);

        const route = `/contracts/${contract.id}`;
        const trial = await checkoutTrial(route, date);
        expect(trial.settlement).toMatchObject({
          refundLines: [{ key: 'deposit', amount: '100.00' }],
          deductLines: [{ key: 'unpaid_debt', amount: '90.00' }],
          settlementDisplayTotal: '-10.00',
        });
        trial.settlement.refundLines = refundAmount === null ? [] : [
          { ...trial.settlement.refundLines[0]!, amount: refundAmount, manuallyEdited: true },
        ];
        const submitted = await submitTrial(route, date, contract.version, name, trial);
        expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
        expect(submitted.body.data.contractStatus).toBe('CHECKING_OUT');
        const approval = await prisma.withTenant(companyId, (tx) => tx.approvalInstance.findFirstOrThrow({
          where: { bizEntityId: contract.id, bizScene: 'TENANT_CHECKOUT' },
        }));
        expect(approval.payloadSnapshot).toMatchObject({
          tenantV2Settlement: {
            netRefundOrCollect: net,
            refundLines: [{ key: 'deposit', amount: refundAmount ?? '100.00' }],
          },
        });
        expect((await decide(approval.id)).status).toBe(200);
        const bills = await prisma.withTenant(companyId, (tx) => tx.financeBill.findMany({
          where: { contractId: contract.id, sourceType: 'CHECKOUT_SETTLEMENT' },
        }));
        expect(bills).toHaveLength(1);
        return bills[0]!;
      } finally {
        await prisma.withTenant(companyId, (tx) => tx.businessRuleConfig.update({
          where: gateWhere, data: { rulePayload: previousGates },
        }));
      }
    }

    async function checkoutExportRows(route: string) {
      const response = await app.inject({
        method: 'GET', url: `/api/v1/finance/${route}`, headers: { authorization: `Bearer ${adminToken}` },
      });
      expect(response.statusCode).toBe(200);
      const book = XLSX.read(response.rawPayload, { type: 'buffer' });
      return XLSX.utils.sheet_to_json<Record<string, string>>(book.Sheets[book.SheetNames[0]!]!, { raw: false });
    }

    it.each(['单笔', '批量'] as const)('退房并入抵券后 90 元欠租，%s核销只生成一份 90 元流水', async (entry) => {
      const settlement = await approveDepositCheckout(`ISSUE220-${entry === '单笔' ? 'SINGLE' : 'BATCH'}`, '0.00', '-90.00');
      const rent = await loadFirstRentBill(settlement.contractId!);
      expect(rent).toMatchObject({ billStatus: 'SETTLED', deletedAt: null });
      expect(rent.debtAmount.toFixed(2)).toBe('0.00');
      expect(rent.realAmount.toFixed(2)).toBe('0.00');
      expect(rent.items.map((item) => item.couponMoney.toFixed(2))).toEqual(['10.00']);

      const keyword = encodeURIComponent(settlement.counterpartyName);
      const bills = await request('GET', `/finance/bills?keyword=${keyword}&quickFilter=PENDING_RECV`);
      expect(bills.status).toBe(200);
      expect(bills.body.data).toMatchObject([{ id: settlement.id, debtAmount: '90.00' }]);
      const summary = await request('GET', `/finance/bills/balance-summary?keyword=${keyword}`);
      expect(summary.status).toBe(200);
      expect(summary.body.data.income).toMatchObject({ pendingRecv: '90.00', receivable: '190.00' });
      for (const filter of ['ALL', 'UNPAID', 'SETTLED', 'BAD_DEBT']) {
        const records = await request('GET', `/finance/arrears-records?keyword=${keyword}&repaymentFilter=${filter}`);
        expect(records.status).toBe(200);
        const includesDebt = filter === 'ALL' || filter === 'UNPAID';
        expect(records.body.data.summary.unpaidDebtTotal).toBe(includesDebt ? '90.00' : '0.00');
        expect(records.body.data.items.filter((item: { id: string }) => item.id === rent.id || item.id === settlement.id))
          .toMatchObject(includesDebt ? [{ id: settlement.id, debtAmount: '90.00' }] : []);
      }
      const legacyArrears = await request('GET', '/finance/arrears?counterpartyType=TENANT');
      expect(legacyArrears.status).toBe(200);
      expect(legacyArrears.body.data.items.filter((item: { contractId: string }) => item.contractId === settlement.contractId))
        .toMatchObject([{ id: settlement.id, debtAmount: '90.00' }]);

      if (entry === '单笔') {
        for (const category of ['US_TO_OTHER', 'INTER_BRANCH']) {
          const records = await request('GET', `/finance/arrears-records?keyword=${keyword}&category=${category}`);
          expect(records.status).toBe(200);
          expect(records.body.data).toMatchObject({ summary: { totalCount: 0, unpaidDebtTotal: '0.00' }, items: [] });
        }
        for (const viewMode of ['summary', 'items']) {
          const rows = await checkoutExportRows(`bills/export?keyword=${keyword}&quickFilter=PENDING_RECV&viewMode=${viewMode}`);
          expect(rows.length).toBeGreaterThan(0);
          expect([...new Set(rows.map((row) => row['账单编号']))]).toEqual([settlement.billCode]);
        }
        const rows = await checkoutExportRows(`arrears-records/export?keyword=${keyword}&repaymentFilter=UNPAID`);
        expect(rows).toMatchObject([{ 姓名: settlement.counterpartyName, 剩余欠款: '90.00' }]);
        const legacyRows = await checkoutExportRows('arrears/export?counterpartyType=TENANT');
        expect(legacyRows.filter((row) => row['欠款人姓名'] === settlement.counterpartyName).map((row) => row['账单编号']))
          .toEqual([settlement.billCode]);
      }

      const original = await request('POST', `/finance/bills/${rent.id}/settle`, {
        ...payment, tradeAmount: '90.00', version: rent.version,
      });
      expect(original.status).toBe(409);
      expect(original.body.error.code).toBe('STATE_TRANSITION_INVALID');
      const tenant = await resolveTenantFromBearer(prisma, `Bearer ${adminToken}`, randomUUID());
      expect(tenant).not.toBeNull();
      await expect(app.get(FinanceService).markBillReceivedWithoutFlow(tenant!, rent.id, '90.00'))
        .rejects.toMatchObject({ status: 409 });

      let flowId: string;
      if (entry === '批量') {
        const result = await request('POST', '/finance/bills/batch-settle', {
          billIds: [rent.id, settlement.id], paymentMethodCode: 'cash', transactionAt: payment.transactionAt,
        });
        expect(result.status).toBe(200);
        expect(result.body.data.settledCount).toBe(1);
        expect(result.body.data.generatedFlowIds).toHaveLength(1);
        [flowId] = result.body.data.generatedFlowIds;
      } else {
        const result = await request('POST', `/finance/bills/${settlement.id}/settle`, {
          ...payment, tradeAmount: '90.00', version: settlement.version,
        });
        expect(result.status).toBe(200);
        flowId = result.body.data.id;
      }
      const flow = await prisma.withTenant(companyId, (tx) => tx.financeFlowRecord.findUniqueOrThrow({ where: { id: flowId } }));
      expect(flow.tradeAmount.toFixed(2)).toBe('90.00');
      expect((await loadBillWithItems(rent.id)).flowAllocations).toEqual([]);
      expect((await loadBillWithItems(settlement.id)).realAmount.toFixed(2)).toBe('90.00');
      const remaining = await request('GET', `/finance/arrears-records?keyword=${keyword}&repaymentFilter=UNPAID`);
      expect(remaining.status).toBe(200);
      expect(remaining.body.data).toMatchObject({ summary: { totalCount: 0, unpaidDebtTotal: '0.00' }, items: [] });
    });

    it('多期欠租并入同一退房单，保留原单实收、代金券、旧流水与逐期审计', async () => {
      const room = await createCouponRoom('ISSUE220-MULTI');
      const name = `测试-勿用 多期退房 ${tag}`;
      const contract = await registerAndSignCouponTenant(room.id, name, {
        leaseEndtime: '2027-01-31', limitYear: 0, limitMonth: 3, generateAllStageBills: true,
      });
      const originals = await prisma.withTenant(companyId, (tx) => tx.financeBill.findMany({
        where: { contractId: contract.id, sourceType: 'CONTRACT_CYCLE' },
        orderBy: { billPeriodStart: 'asc' },
      }));
      expect(originals.map((bill) => bill.billTerm)).toEqual(['1/3期', '2/3期', '3/3期']);
      const [first, second, future] = originals;
      const receipt = await request('POST', `/finance/bills/${first.id}/settle`, { ...payment, version: first.version });
      expect(receipt.status).toBe(200);
      expect((await decide(await approveCouponForBill(room.id, first.id, '测试-勿用 多期现金券'))).status).toBe(200);
      await prisma.withTenant(companyId, (tx) => tx.financeBill.update({
        where: { id: second.id }, data: { billStatus: 'OVERDUE', isOverdue: true, overdueDays: 4 },
      }));
      const before = await loadBillWithItems(first.id);
      expect(before.debtAmount.toFixed(2)).toBe('60.00');
      const route = `/contracts/${contract.id}`;
      const date = '2026-12-31';
      const trial = await checkoutTrial(route, date);
      expect(trial.settlement.deductLines).toMatchObject([{ key: 'unpaid_debt', amount: '160.00' }]);
      const checkout = await submitTrial(route, date, contract.version, name, trial);
      expect(checkout.status, JSON.stringify(checkout.body)).toBe(200);
      expect(checkout.body.data.contractStatus).toBe('SETTLED_CLOSED');

      const settlement = await prisma.withTenant(companyId, (tx) => tx.financeBill.findFirstOrThrow({
        where: { contractId: contract.id, sourceType: 'CHECKOUT_SETTLEMENT' },
      }));
      expect(settlement.debtAmount.toFixed(2)).toBe('160.00');
      const saved = await loadBillWithItems(first.id);
      expect(saved).toEqual({
        ...before, billStatus: 'SETTLED', receivableAmount: before.receivableAmount.minus('60.00'),
        debtAmount: before.debtAmount.minus('60.00'),
        items: before.items.map((item, index) => ({
          ...item, arrearsCarryMoney: item.arrearsCarryMoney.plus('60.00'), updatedAt: saved.items[index].updatedAt,
        })),
        version: before.version + 1, updatedAt: saved.updatedAt,
      });
      expect(saved.realAmount.toFixed(2)).toBe('30.00');
      expect(saved.flowAllocations.map((allocation) => allocation.flowId)).toEqual([receipt.body.data.id]);
      const flowRows = await checkoutExportRows('flows/export?viewMode=items&tradeDirection=RECEIVABLE');
      expect(flowRows.filter((row) => row['财务流水号'] === receipt.body.data.serialNumber)
        .map((row) => Number(row['实收金额']))).toEqual([30]);
      expect((await loadBillWithItems(second.id)).debtAmount.toFixed(2)).toBe('0.00');
      expect((await loadBillWithItems(future.id)).billStatus).toBe('CANCELLED');
      const audits = await prisma.withTenant(companyId, (tx) => tx.financialAuditLog.findMany({
        where: { entityId: { in: originals.map((bill) => bill.id) }, actionCode: 'BILL_DEBT_MERGED_INTO_CHECKOUT' },
      }));
      expect(audits).toHaveLength(2);
      for (const [original, amount] of [[first, '-60.00'], [second, '-100.00']] as const) {
        const audit = audits.find((row) => row.entityId === original.id);
        expect(audit?.deltaAmount?.toFixed(2)).toBe(amount);
        expect(audit?.afterState).toMatchObject({ contractId: contract.id, settlementBillId: settlement.id, billStatus: 'SETTLED' });
      }
      const keyword = encodeURIComponent(name);
      const overdue = await request('GET', `/finance/bills?keyword=${keyword}&quickFilter=OVERDUE`);
      expect(overdue.status).toBe(200);
      expect(overdue.body.data).toEqual([]);
      expect(await checkoutExportRows(`bills/export?keyword=${keyword}&quickFilter=OVERDUE`)).toEqual([]);
    });

    async function reopenRentAfterCheckout(roomCode: string, name: string, date: string, transactionAt = `${date}T12:00:00.000Z`) {
      const room = await createCouponRoom(roomCode);
      const contract = await registerAndSignCouponTenant(room.id, name, {
        leaseStarttime: `${date.slice(0, 7)}-01`, leaseEndtime: date, limitYear: 0, limitMonth: 1,
      });
      const original = await loadFirstRentBill(contract.id);
      const originalRoute = `/finance/bills/${original.id}`;
      const receipt = await request('POST', `${originalRoute}/settle`, {
        ...payment, transactionAt, version: original.version,
      });
      expect(receipt.status).toBe(200);
      expect(receipt.body.data.tradeAmount).toBe('30.00');

      const route = `/contracts/${contract.id}`;
      const trial = await checkoutTrial(route, date);
      expect(trial.settlement).toMatchObject({
        refundLines: [], deductLines: [{ key: 'unpaid_debt', amount: '70.00' }],
      });
      const checkout = await submitTrial(route, date, contract.version, name, trial);
      expect(checkout.status).toBe(200);
      expect(checkout.body.data.contractStatus).toBe('SETTLED_CLOSED');
      const settlement = await prisma.withTenant(companyId, (tx) => tx.financeBill.findFirstOrThrow({
        where: { contractId: contract.id, sourceType: 'CHECKOUT_SETTLEMENT' },
      }));
      expect((await request('GET', originalRoute)).body.data).toMatchObject({
        receivableAmount: '30.00', originalReceivableAmount: '100.00', realAmount: '30.00', debtAmount: '0.00',
        items: [{ outstandingAmount: '0.00' }],
      });

      const flow = receipt.body.data;
      const reversed = await request('POST', `/finance/flows/${flow.id}/reverse`, {
        reverseReason: '测试-勿用 红冲退房前部分收款', version: flow.version,
      });
      expect(reversed.status, JSON.stringify(reversed.body)).toBe(200);
      const reopened = await request('GET', originalRoute);
      expect(reopened.status).toBe(200);
      expect(reopened.body.data).toMatchObject({
        billStatus: 'PENDING', receivableAmount: '30.00', originalReceivableAmount: '100.00',
        realAmount: '0.00', debtAmount: '30.00',
        items: [{ amount: '100.00', realAmount: '0.00', outstandingAmount: '30.00' }],
        flows: [{ id: flow.id, allocatedAmount: '30.00', isReversed: true }],
      });
      expect(await loadBillWithItems(settlement.id)).toMatchObject({
        realAmount: settlement.realAmount, debtAmount: original.debtAmount.minus('30.00'), version: settlement.version,
      });
      return { original, originalRoute, settlement, version: reopened.body.data.version as number };
    }

    it('退房结转 70 元后红冲原单 30 元，只重开原单的这 30 元', async () => {
      const name = `测试-勿用 退房后红冲 ${tag}`;
      const { originalRoute, settlement, version } = await reopenRentAfterCheckout('ISSUE220-REVERSAL', name, '2026-11-30');
      const summary = await request('GET', `/finance/bills/balance-summary?keyword=${encodeURIComponent(name)}`);
      expect(summary.status).toBe(200);
      expect(summary.body.data.income).toMatchObject({ pendingRecv: '100.00', received: '0.00' });

      const recollected = await request('POST', `${originalRoute}/settle`, {
        ...payment, version,
      });
      expect(recollected.status).toBe(200);
      expect(recollected.body.data.tradeAmount).toBe('30.00');
      const remaining = await request('GET', `/finance/bills?quickFilter=PENDING_RECV&keyword=${encodeURIComponent(name)}`);
      expect(remaining.status).toBe(200);
      expect(remaining.body.data).toMatchObject([{ id: settlement.id, debtAmount: '70.00' }]);
    });

    it('退房结转后红冲 30 元，逾期列表、欠款统计和导出恢复原单，改期后欠款与工作台同步', async ({ onTestFinished }) => {
      const room = await createCouponRoom('测试-勿用-ISSUE220-OVERDUE');
      const name = `测试-勿用 逾期退房红冲 ${tag}`;
      const today = shanghaiContractToday(new Date());
      const date = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0)).toISOString().slice(0, 10);
      const dueDate = `${date.slice(0, 7)}-01`;
      const contract = await registerAndSignCouponTenant(room.id, name, {
        leaseStarttime: dueDate, leaseEndtime: date, limitYear: 0, limitMonth: 1, advanceDay: 0,
      });
      const original = await loadFirstRentBill(contract.id);
      expect(original.tradeDate.toISOString().slice(0, 10)).toBe(dueDate);
      await prisma.withTenant(companyId, (tx) => tx.financeBill.update({
        where: { id: original.id }, data: { isOverdue: true, overdueDays: 1, billStatus: 'OVERDUE' },
      }));
      const billRoute = `/finance/bills/${original.id}`;
      const receipt = await request('POST', `${billRoute}/settle`, {
        ...payment, transactionAt: `${date}T12:00:00.000Z`, version: original.version,
      });
      expect(receipt.status).toBe(200);

      const contractRoute = `/contracts/${contract.id}`;
      const trial = await checkoutTrial(contractRoute, date);
      expect(trial.settlement.deductLines).toMatchObject([{ key: 'unpaid_debt', amount: '70.00' }]);
      const checkout = await submitTrial(contractRoute, date, contract.version, name, trial);
      expect(checkout.status, JSON.stringify(checkout.body)).toBe(200);
      expect(checkout.body.data.contractStatus).toBe('SETTLED_CLOSED');

      const keyword = encodeURIComponent(original.billCode);
      const overdueQuery = `keyword=${keyword}&quickFilter=OVERDUE`;
      const arrearsQuery = `keyword=${keyword}&repaymentFilter=UNPAID`;
      const legacyRoute = '/finance/arrears?counterpartyType=TENANT';
      const workbenchRoute = '/workbench/overview?role=finance';
      // 工作台基准和两次编辑使用同一个上海日历日，即使用例恰好跨过午夜。
      vi.useFakeTimers({ toFake: ['Date'] });
      onTestFinished(() => { vi.useRealTimers(); });
      const [closed, beforeArrears, beforeLegacy, beforeDashboard, beforeWorkbench] = await Promise.all([
        request('GET', `/finance/bills?${overdueQuery}`),
        request('GET', `/finance/arrears-records?${arrearsQuery}&overdueTerm=OVERDUE`),
        request('GET', legacyRoute),
        request('GET', '/reports/dashboard'),
        request('GET', workbenchRoute),
      ]);
      for (const response of [closed, beforeArrears, beforeLegacy, beforeDashboard]) expect(response.status).toBe(200);
      expect(beforeWorkbench.status).toBe(200);
      const otherOverdueDebt = beforeWorkbench.body.data.kpis.overdueTenantDebtAmount;
      expect(closed.body.data).toEqual([]);
      expect(beforeArrears.body.data).toMatchObject({ summary: { totalCount: 0, unpaidDebtTotal: '0.00' }, items: [] });

      const flow = receipt.body.data;
      const reversed = await request('POST', `/finance/flows/${flow.id}/reverse`, {
        reverseReason: '测试-勿用 红冲逾期原单的部分收款', version: flow.version,
      });
      expect(reversed.status, JSON.stringify(reversed.body)).toBe(200);
      const overdueDays = (shanghaiContractToday(new Date(reversed.body.data.transactionAt)).getTime() -
        original.tradeDate.getTime()) / 86_400_000;
      expect(overdueDays).toBeGreaterThan(15);
      const reopened = { id: original.id, tradeDate: dueDate, debtAmount: '30.00', isOverdue: true, overdueDays };
      const [list, balance, arrears, notOverdue, legacy, dashboard] = await Promise.all([
        request('GET', `/finance/bills?${overdueQuery}`),
        request('GET', `/finance/bills/balance-summary?${overdueQuery}`),
        request('GET', `/finance/arrears-records?${arrearsQuery}&overdueTerm=OVERDUE`),
        request('GET', `/finance/arrears-records?${arrearsQuery}&overdueTerm=NOT_OVERDUE`),
        request('GET', legacyRoute),
        request('GET', '/reports/dashboard'),
      ]);
      for (const response of [list, balance, arrears, notOverdue, legacy, dashboard]) expect(response.status).toBe(200);
      expect(list.body.data).toMatchObject([reopened]);
      expect(balance.body.data.income.pendingRecv).toBe('30.00');
      expect(arrears.body.data).toMatchObject({ summary: { totalCount: 1, unpaidDebtTotal: '30.00' }, items: [reopened] });
      expect(notOverdue.body.data).toMatchObject({ summary: { totalCount: 0, unpaidDebtTotal: '0.00' }, items: [] });
      expect(legacy.body.data.items).toContainEqual(expect.objectContaining(reopened));
      expect(dashboard.body.data.financeSummary.overdueBuckets.d15plus)
        .toBe(beforeDashboard.body.data.financeSummary.overdueBuckets.d15plus + 1);
      expect(legacy.body.data.summary.overdueBuckets.d15plus).toBe(beforeLegacy.body.data.summary.overdueBuckets.d15plus + 1);

      for (const viewMode of ['summary', 'items']) {
        const rows = await checkoutExportRows(`bills/export?${overdueQuery}&viewMode=${viewMode}`);
        expect(rows).toMatchObject([{ 账单编号: original.billCode, 应收付金额: viewMode === 'summary' ? '30.00' : '100.00' }]);
        if (viewMode === 'items') expect(rows[0]['是否逾期']).toBe('是');
      }
      const arrearsRows = await checkoutExportRows(`arrears-records/export?${arrearsQuery}&overdueTerm=OVERDUE`);
      expect(arrearsRows).toMatchObject([{ 姓名: name, 剩余欠款: '30.00' }]);
      const legacyRows = await checkoutExportRows('arrears/export?counterpartyType=TENANT');
      const exported = legacyRows.find((row) => row['账单编号'] === original.billCode);
      expect(Number(exported?.['逾期天数'])).toBe(overdueDays);
      expect(Number(exported?.['待结欠款'])).toBe(30);

      const readEditedDebt = async () => {
        const [overdue, current, workbench] = await Promise.all([
          request('GET', `/finance/arrears-records?${arrearsQuery}&overdueTerm=OVERDUE`),
          request('GET', `/finance/arrears-records?${arrearsQuery}&overdueTerm=NOT_OVERDUE`),
          request('GET', workbenchRoute),
        ]);
        for (const response of [overdue, current, workbench]) expect(response.status).toBe(200);
        return {
          overdue: overdue.body.data,
          current: current.body.data,
          tenantOverdueDebt: workbench.body.data.kpis.overdueTenantDebtAmount,
          reminders: workbench.body.data.financeAnalytics.reminderLists.overdueTenant.filter(
            (row: { id: string }) => row.id === original.id,
          ),
        };
      };
      const editDay = shanghaiContractToday(new Date());
      const todayStr = editDay.toISOString().slice(0, 10);
      const dueToday = await request('PATCH', billRoute, {
        receivableAmount: '30.00', tradeDate: todayStr, version: list.body.data[0].version,
      });
      expect(dueToday.status).toBe(200);
      const noDebt = { summary: { totalCount: 0, unpaidDebtTotal: '0.00' }, items: [] };
      const thirtyYuan = { totalCount: 1, unpaidDebtTotal: '30.00' };
      expect(await readEditedDebt()).toMatchObject({
        overdue: noDebt,
        current: { summary: thirtyYuan, items: [{ ...reopened, tradeDate: todayStr, isOverdue: false, overdueDays: 0 }] },
        tenantOverdueDebt: otherOverdueDebt,
        reminders: [],
      });

      const yesterday = new Date(editDay.getTime() - 86_400_000).toISOString().slice(0, 10);
      const pastDue = await request('PATCH', billRoute, { tradeDate: yesterday, version: dueToday.body.data.version });
      expect(pastDue.status).toBe(200);
      expect(await readEditedDebt()).toMatchObject({
        overdue: { summary: thirtyYuan, items: [{ ...reopened, tradeDate: yesterday, overdueDays: 1 }] },
        current: noDebt,
        tenantOverdueDebt: addMoney(otherOverdueDebt, '30.00'),
        reminders: [{ id: original.id, amount: '30.00', tradeDate: yesterday, overdueDays: 1 }],
      });

      expect((await request('POST', `${billRoute}/settle`, {
        ...payment, version: pastDue.body.data.version,
      })).status).toBe(200);
      const collected = await request('GET', `/finance/bills?${overdueQuery}`);
      expect(collected.status).toBe(200);
      expect(collected.body.data).toEqual([]);
      const remaining = await request('GET', `/finance/bills?quickFilter=PENDING_RECV&keyword=${encodeURIComponent(name)}`);
      expect(remaining.status).toBe(200);
      expect(remaining.body.data).toMatchObject([{ sourceType: 'CHECKOUT_SETTLEMENT', debtAmount: '70.00' }]);
    });

    it.each([['核销', '改价'], ['改价', '核销']] as const)(
      '红冲重开的原单昨天到期，今天先%s再%s结清后，已还完统计和导出仍记逾期 1 天',
      async (first, second) => {
        const today = shanghaiContractToday(new Date());
        const checkoutDate = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0)).toISOString().slice(0, 10);
        const name = `测试-勿用 逾期先${first} ${tag}`;
        const { original, originalRoute, settlement, version } = await reopenRentAfterCheckout(
          `测试-勿用-220-先${first}`, name, checkoutDate,
        );
        const restorePolicy = await allowBillPriceChanges();
        const now = new Date();
        const yesterday = new Date(shanghaiContractToday(now).getTime() - 86_400_000).toISOString().slice(0, 10);
        try {
          vi.useFakeTimers({ toFake: ['Date'], now });
          const pastDue = await request('PATCH', originalRoute, { tradeDate: yesterday, version });
          expect(pastDue.status).toBe(200);
          expect(pastDue.body.data).toMatchObject({ debtAmount: '30.00', isOverdue: true, overdueDays: 1 });
          for (const step of [first, second]) {
            const bill = await loadBillWithItems(original.id);
            const result = step === '核销'
              ? await request('POST', `${originalRoute}/settle`, {
                  ...payment, tradeAmount: '10.00', transactionAt: now.toISOString(), version: bill.version,
                })
              : await request('PATCH', originalRoute, { receivableAmount: '10.00', tradeDate: yesterday, version: bill.version });
            expect(result.status, JSON.stringify(result.body)).toBe(200);
          }
        } finally {
          vi.useRealTimers();
          await restorePolicy();
        }

        const keyword = `keyword=${encodeURIComponent(original.billCode)}`;
        const arrearsQuery = `${keyword}&repaymentFilter=SETTLED&overdueTerm=OVERDUE`;
        const records = await request('GET', `/finance/arrears-records?${arrearsQuery}`);
        expect(records.status).toBe(200);
        expect(records.body.data).toMatchObject({
          summary: { totalCount: 1, unpaidDebtTotal: '0.00' },
          items: [{
            id: original.id, tradeDate: yesterday, repaymentStatus: 'SETTLED', isOverdue: true, overdueDays: 1,
            receivableAmount: '10.00', realAmount: '10.00', debtAmount: '0.00',
          }],
        });
        expect(await checkoutExportRows(`arrears-records/export?${arrearsQuery}`)).toMatchObject([{
          姓名: name, 欠款时间: yesterday, 欠款总金额: '10.00', 剩余欠款: '0.00', 还款状态: '已还完',
        }]);
        expect(await checkoutExportRows(`bills/export?${keyword}&viewMode=items`)).toMatchObject([{
          账单编号: original.billCode, 是否逾期: '是', 实收金额: '10.00', 欠款抵扣: '70.00',
        }]);
        const currentOverdue = await request('GET', `/finance/bills?${keyword}&quickFilter=OVERDUE`);
        expect(currentOverdue.status).toBe(200);
        expect(currentOverdue.body.data).toEqual([]);
        const remaining = await request('GET', `/finance/bills?keyword=${encodeURIComponent(name)}&quickFilter=PENDING_RECV`);
        expect(remaining.status).toBe(200);
        expect(remaining.body.data).toMatchObject([{
          id: settlement.id, sourceType: 'CHECKOUT_SETTLEMENT', receivableAmount: '70.00', realAmount: '0.00', debtAmount: '70.00',
        }]);
      },
    );

    it.each([
      { receiptDay: '今天', direction: '今天改昨天', late: true },
      { receiptDay: '今天', direction: '昨天改今天', late: false },
      // review 6160074280：分步改期时写入的编辑日逾期不能成为结清历史。
      { receiptDay: '无', direction: '今天改昨天', late: false },
      { receiptDay: '昨天', direction: '今天改昨天', late: false, omitUnchangedDate: true },
    ])('结转原单末笔收款日为$receiptDay，应收日$direction并降价结清，一次与两次保存的历史相同', async ({
      receiptDay, direction, late, omitUnchangedDate,
    }) => {
      const now = new Date();
      const today = shanghaiContractToday(now);
      const todayStr = today.toISOString().slice(0, 10);
      const yesterday = new Date(today.getTime() - 86_400_000).toISOString().slice(0, 10);
      const checkoutDate = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0)).toISOString().slice(0, 10);
      const dueYesterday = direction === '今天改昨天';
      const due = dueYesterday ? yesterday : todayStr;
      const hasReceipt = receiptDay !== '无';
      const settledAmount = hasReceipt ? '10.00' : '0.00';
      const startTime = receiptDay === '昨天' ? new Date(now.getTime() - 86_400_000) : now;
      const name = `测试-勿用 ${direction} 收款日${receiptDay} ${tag}`;
      // 原 30.00 的入账日曾误填为明天；红冲后这条分摊不再代表结清日。
      const reversedReceiptAt = new Date(today.getTime() + 86_400_000).toISOString();

      const saveAndRead = async (mode: '一次' | '两次') => {
        const { original, originalRoute, settlement, version } = await reopenRentAfterCheckout(
          `测试-勿用-${direction}-${receiptDay}-${mode}`, name, checkoutDate, reversedReceiptAt,
        );
        vi.useFakeTimers({ toFake: ['Date'], now: startTime });
        try {
          const start = await request('PATCH', originalRoute, { tradeDate: dueYesterday ? todayStr : yesterday, version });
          expect(start.status).toBe(200);
          expect(start.body.data).toMatchObject({ debtAmount: '30.00', isOverdue: !dueYesterday, overdueDays: dueYesterday ? 0 : 1 });
          let editVersion = start.body.data.version;
          if (hasReceipt) {
            const receipt = await request('POST', `${originalRoute}/settle`, {
              ...payment, tradeAmount: '10.00', transactionAt: startTime.toISOString(), version: editVersion,
            });
            expect(receipt.status).toBe(200);
            editVersion = (await loadBillWithItems(original.id)).version;
          }
          vi.setSystemTime(now);
          if (mode === '两次') {
            const dateOnly = await request('PATCH', originalRoute, { tradeDate: due, version: editVersion });
            expect(dateOnly.status).toBe(200);
            expect(dateOnly.body.data).toMatchObject({
              debtAmount: hasReceipt ? '20.00' : '30.00', isOverdue: dueYesterday, overdueDays: dueYesterday ? 1 : 0,
            });
            editVersion = dateOnly.body.data.version;
          }
          const saved = await request('PATCH', originalRoute, {
            ...(mode === '两次' && omitUnchangedDate ? {} : { tradeDate: due }),
            receivableAmount: settledAmount, version: editVersion,
          });
          expect(saved.status, JSON.stringify(saved.body)).toBe(200);
        } finally {
          vi.useRealTimers();
        }

        const keyword = `keyword=${encodeURIComponent(original.billCode)}`;
        const readBucket = async (term: 'OVERDUE' | 'NOT_OVERDUE') => {
          const query = `${keyword}&repaymentFilter=SETTLED&overdueTerm=${term}`;
          const records = await request('GET', `/finance/arrears-records?${query}`);
          expect(records.status).toBe(200);
          const included = late && term === 'OVERDUE';
          expect(records.body.data.items).toMatchObject(included ? [{
            id: original.id, tradeDate: due, repaymentStatus: 'SETTLED', isOverdue: true, overdueDays: 1,
          }] : []);
          const rows = await checkoutExportRows(`arrears-records/export?${query}`);
          expect(rows).toMatchObject(included ? [{
            姓名: name, 欠款时间: due, 欠款总金额: '10.00', 剩余欠款: '0.00', 还款状态: '已还完',
          }] : []);
          return records.body.data.summary;
        };
        const rows = await checkoutExportRows(`bills/export?${keyword}&viewMode=items`);
        expect(rows).toMatchObject([{ 账单编号: original.billCode, 实收金额: settledAmount, 欠款抵扣: '70.00' }]);
        const bill = await loadBillWithItems(original.id);
        return {
          tradeDate: bill.tradeDate.toISOString().slice(0, 10), status: bill.billStatus,
          receivable: bill.receivableAmount.toFixed(2), received: bill.realAmount.toFixed(2), debt: bill.debtAmount.toFixed(2),
          checkoutDebt: (await loadBillWithItems(settlement.id)).debtAmount.toFixed(2),
          isOverdue: bill.isOverdue, days: bill.overdueDays, excelOverdue: rows[0]['是否逾期'],
          overdue: await readBucket('OVERDUE'), notOverdue: await readBucket('NOT_OVERDUE'),
        };
      };

      const restorePolicy = await allowBillPriceChanges();
      try {
        const separate = await saveAndRead('两次');
        expect(separate).toEqual({
          tradeDate: due, status: 'SETTLED', receivable: settledAmount, received: settledAmount, debt: '0.00', checkoutDebt: '70.00',
          isOverdue: late, days: late ? 1 : 0, excelOverdue: late ? '是' : '否',
          overdue: { totalCount: late ? 1 : 0, unpaidDebtTotal: '0.00' },
          notOverdue: { totalCount: 0, unpaidDebtTotal: '0.00' },
        });
        expect(await saveAndRead('一次')).toEqual(separate);
      } finally {
        await restorePolicy();
      }
    });

    it('同月结转 60 元后，各账单汇总和报表仍计入原单实收 30 元及已抵券 10 元', async () => {
      const today = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
      }).format(new Date());
      const month = today.slice(0, 7);
      const startDate = `${month}-01`;
      const endDate = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10);
      const reportQuery = new URLSearchParams({ storeId: storeA, startDate, endDate });
      const planRoute = 'plan?hasHousing=true';
      const loadTotals = async () => {
        const [plan, workbench, dashboard, report] = await Promise.all([
          request('GET', `/finance/${planRoute}`),
          request('GET', '/workbench/overview?role=finance'),
          request('GET', '/reports/dashboard'),
          request('GET', `/reports/summary?${reportQuery}`),
        ]);
        for (const response of [plan, workbench, dashboard, report]) expect(response.status).toBe(200);
        return {
          plan: plan.body.data.find((row: { month: string }) => row.month === month),
          workbench: workbench.body.data.financeAnalytics.monthReceivable,
          dashboard: dashboard.body.data.financeSummary,
          report: report.body.data.financeSummary,
        };
      };
      const before = await loadTotals();
      const room = await createCouponRoom('ISSUE220-REPORTS');
      const name = `测试-勿用 结转报表 ${tag}`;
      const contract = await registerAndSignCouponTenant(room.id, name, {
        leaseStarttime: startDate, leaseEndtime: endDate, limitYear: 0, limitMonth: 1, advanceDay: 0,
      });
      const bill = await loadFirstRentBill(contract.id);
      expect(bill.tradeDate.toISOString().slice(0, 7)).toBe(month);
      const receipt = await request('POST', `/finance/bills/${bill.id}/settle`, {
        ...payment, transactionAt: `${startDate}T12:00:00.000Z`, version: bill.version,
      });
      expect(receipt.status).toBe(200);
      expect((await decide(await approveCouponForBill(room.id, bill.id, '测试-勿用 报表十元券'))).status).toBe(200);
      const route = `/contracts/${contract.id}`;
      const trial = await checkoutTrial(route, endDate);
      expect(trial.settlement).toMatchObject({
        refundLines: [], deductLines: [{ key: 'unpaid_debt', amount: '60.00' }],
      });
      const checkout = await submitTrial(route, endDate, contract.version, name, trial);
      expect(checkout.status, JSON.stringify(checkout.body)).toBe(200);
      expect(checkout.body.data.contractStatus).toBe('SETTLED_CLOSED');

      const summary = await request('GET', `/finance/bills/balance-summary?keyword=${encodeURIComponent(name)}`);
      expect(summary.status).toBe(200);
      expect(summary.body.data.income).toMatchObject({
        receivable: '90.00', received: '30.00', pendingRecv: '60.00', coupon: '10.00', offset: '10.00',
      });
      const roomDetail = await request('GET', `/qft-replica/rooms/${room.id}/detail-modal`);
      expect(roomDetail.status).toBe(200);
      expect(roomDetail.body.data.billToolbarSummary).toMatchObject({
        totalReceivable: '90.00', received: '30.00', unreceived: '60.00', rent: '30.00',
      });

      const after = await loadTotals();
      expect(subMoney(after.plan.receivableTotal, before.plan?.receivableTotal ?? '0.00')).toBe('90.00');
      expect(subMoney(after.plan.settledReceivable, before.plan?.settledReceivable ?? '0.00')).toBe('30.00');
      expect(subMoney(after.plan.openReceivable, before.plan?.openReceivable ?? '0.00')).toBe('60.00');
      const planRows = await checkoutExportRows('plan/export?hasHousing=true');
      const planRow = planRows.find((row) => row['账期月份'] === month)!;
      expect([
        Number(planRow['计划应收']), Number(planRow['已收金额']), Number(planRow['待收余额']),
      ]).toEqual([Number(after.plan.receivableTotal), Number(after.plan.settledReceivable), Number(after.plan.openReceivable)]);
      expect(subMoney(after.workbench.total, before.workbench.total)).toBe('90.00');
      expect(subMoney(after.workbench.settled, before.workbench.settled)).toBe('30.00');
      expect(subMoney(after.workbench.unsettled, before.workbench.unsettled)).toBe('60.00');
      expect(subMoney(after.dashboard.settledReceivable, before.dashboard.settledReceivable)).toBe('30.00');
      expect(subMoney(after.dashboard.openReceivableDebt, before.dashboard.openReceivableDebt)).toBe('60.00');
      expect(subMoney(after.report.receivableTotal, before.report.receivableTotal)).toBe('90.00');
      expect(subMoney(after.report.receivableSettled, before.report.receivableSettled)).toBe('30.00');
      expect(subMoney(after.report.receivableDebt, before.report.receivableDebt)).toBe('60.00');
    });

    it('审批结转抵券后 90 元欠租，原单详情保留历史明细且单头与明细待收均为零', async () => {
      const settlement = await approveDepositCheckout('ISSUE220-DETAIL', '0.00', '-90.00');
      const original = await loadFirstRentBill(settlement.contractId!);
      const detail = await request('GET', `/finance/bills/${original.id}`);
      expect(detail.status).toBe(200);
      expect(detail.body.data).toMatchObject({
        billStatus: 'SETTLED', receivableAmount: '0.00', originalReceivableAmount: '90.00',
        realAmount: '0.00', debtAmount: '0.00',
        items: [{ level2Code: 'rent', amount: '90.00', realAmount: '0.00', couponMoney: '10.00', outstandingAmount: '0.00' }],
        flows: [],
      });
      expect(settlement.debtAmount.toFixed(2)).toBe('90.00');
      const settle = await request('POST', `/finance/bills/${original.id}/settle`, {
        ...payment, tradeAmount: '90.00', version: original.version,
      });
      expect(settle.status).toBe(409);
      expect(settle.body.error.code).toBe('STATE_TRANSITION_INVALID');
    });

    it('待审时原单可收款，旧欠款快照批准失败，驳回后可继续核销原单', async () => {
      const room = await createCouponRoom('ISSUE220-REJECT');
      const previousGates = await setContractGates({ tenantCheckout: true });
      try {
        const name = '测试-勿用 退房欠款待审变化';
        const date = '2026-11-30';
        const contract = await registerAndSignCouponTenant(room.id, name, { leaseEndtime: date, limitYear: 0, limitMonth: 1 });
        const route = `/contracts/${contract.id}`;
        const original = await loadFirstRentBill(contract.id);
        const approvedWhere = { bizEntityId: contract.id, bizScene: 'TENANT_CHECKOUT' } as const;
        const checkout = await submitTrial(route, date, contract.version, name, await checkoutTrial(route, date));
        expect(checkout.status).toBe(200);
        expect(checkout.body.data.contractStatus).toBe('CHECKING_OUT');
        const approval = await prisma.withTenant(companyId, (tx) => tx.approvalInstance.findFirstOrThrow({ where: approvedWhere }));
        const partial = await request('POST', `/finance/bills/${original.id}/settle`, { ...payment, version: original.version });
        expect(partial.status).toBe(200);

        const stale = await decide(approval.id);
        expect(stale.status).toBe(409);
        expect((await request('GET', `/approvals/${approval.id}`)).body.data).toMatchObject({ auditStatus: 'PENDING', version: 1, steps: [] });
        const rejected = await decide(approval.id, 'REJECT');
        expect(rejected.status).toBe(200);
        expect((await request('GET', route)).body.data.contractStatus).toBe('ACTIVE');
        expect(await prisma.withTenant(companyId, (tx) => tx.financeBill.count({
          where: { contractId: contract.id, sourceType: 'CHECKOUT_SETTLEMENT' },
        }))).toBe(0);
        const remaining = await loadBillWithItems(original.id);
        expect(remaining.billStatus).toBe('PARTIAL');
        expect(remaining.debtAmount.toFixed(2)).toBe('70.00');
        const settled = await request('POST', `/finance/bills/${original.id}/settle`, {
          ...payment, tradeAmount: '70.00', version: remaining.version,
        });
        expect(settled.status).toBe(200);
        expect((await loadBillWithItems(original.id)).realAmount.toFixed(2)).toBe('100.00');
      } finally {
        await prisma.withTenant(companyId, (tx) => tx.businessRuleConfig.update({
          where: gateWhere, data: { rulePayload: previousGates },
        }));
      }
    });

    it('已收押金抵完同额欠租时没有新账单，原欠款仍完成结转', async () => {
      const room = await createCouponRoom('ISSUE220-ZERO');
      const name = '测试-勿用 押金抵完欠租';
      const date = '2026-11-30';
      const contract = await registerAndSignCouponTenant(room.id, name, {
        leaseEndtime: date, limitYear: 0, limitMonth: 1, depositMoney: '100.00',
      });
      const deposit = await prisma.withTenant(companyId, (tx) => tx.financeBill.findFirstOrThrow({
        where: { contractId: contract.id, sourceType: 'CONTRACT_CYCLE', billTerm: '押金' },
      }));
      const paymentResult = await request('POST', `/finance/bills/${deposit.id}/settle`, {
        ...payment, transactionAt: `${date}T12:00:00.000Z`, tradeAmount: '100.00', version: deposit.version,
      });
      expect(paymentResult.status).toBe(200);
      const rent = await loadFirstRentBill(contract.id);
      const route = `/contracts/${contract.id}`;
      const trial = await checkoutTrial(route, date);
      expect(trial.settlement).toMatchObject({ netRefundOrCollect: '0.00', deductLines: [{ key: 'unpaid_debt', amount: '100.00' }] });
      const checkout = await submitTrial(route, date, contract.version, name, trial);
      expect(checkout.status).toBe(200);
      expect(checkout.body.data.contractStatus).toBe('SETTLED_CLOSED');
      expect(await prisma.withTenant(companyId, (tx) => tx.financeBill.count({
        where: { contractId: contract.id, sourceType: 'CHECKOUT_SETTLEMENT' },
      }))).toBe(0);
      const merged = await loadBillWithItems(rent.id);
      expect(merged.billStatus).toBe('SETTLED');
      expect(merged.debtAmount.toFixed(2)).toBe('0.00');
      expect(merged.flowAllocations).toHaveLength(0);
      const audit = await prisma.withTenant(companyId, (tx) => tx.financialAuditLog.findFirstOrThrow({
        where: { entityId: rent.id, actionCode: 'BILL_DEBT_MERGED_INTO_CHECKOUT' },
      }));
      expect(audit.afterState).toMatchObject({ contractId: contract.id, settlementBillId: null });
    });

    it.each([
      { code: 'EMPTY', refundAmount: null, net: '10.00' },
      { code: 'EDIT', refundAmount: '10.00', net: '-80.00' },
    ])('已收押金 100 元且抵券后欠租 90 元，退款覆盖 $code 冻结净额 $net', async ({ code, refundAmount, net }) => {
      const bill = await approveDepositCheckout(code, refundAmount, net);
      if (refundAmount === null) {
        expect(bill.tradeDirection).toBe('PAYABLE');
        expect(bill.debtAmount.toFixed(2)).toBe('10.00');
        return;
      }

      expect(bill.tradeDirection).toBe('RECEIVABLE');
      expect(bill.debtAmount.toFixed(2)).toBe('80.00');
      const partial = await request('POST', `/finance/bills/${bill.id}/settle`, { ...payment, version: bill.version });
      expect(partial.status, JSON.stringify(partial.body)).toBe(200);
      expect(partial.body.data.tradeAmount).toBe('30.00');
      expect(partial.body.data.remark).toBe('1.【押金】-10.00;2.【欠款】90.00');
      const updated = await loadBillWithItems(bill.id);
      expect(updated.billStatus).toBe('PARTIAL');
      expect(updated.realAmount.toFixed(2)).toBe('30.00');
      expect(updated.debtAmount.toFixed(2)).toBe('50.00');
      const [refund, debt] = updated.items;
      expect(refund).toMatchObject({ tradeDirection: 'PAYABLE' });
      expect(refund.realAmount.toFixed(2)).toBe('0.00');
      expect(debt).toMatchObject({ tradeDirection: 'RECEIVABLE', remark: '欠款：退房前未结清账单' });
      expect(debt.realAmount.toFixed(2)).toBe('30.00');
      expect(updated.flowAllocations.map((allocation) => ({
        flowId: allocation.flowId, billItemId: allocation.billItemId, amount: allocation.allocatedAmount.toFixed(2),
      }))).toEqual([{ flowId: partial.body.data.id, billItemId: debt.id, amount: '30.00' }]);
    });

    it.each([
      { entry: '单笔', total: '85.00', debtLine: '95.00', remaining: '55.00', lastDebtAlloc: '65.00' },
      { entry: '批量', total: '75.00', debtLine: '85.00', remaining: '45.00', lastDebtAlloc: '55.00' },
    ])('应收退房单改为 $total，部分收款后由$entry收齐，单头、两行和流水一致', async ({
      entry, total, debtLine, remaining, lastDebtAlloc,
    }) => {
      const bill = await approveDepositCheckout(`PRICE-${total}`, '10.00', '-80.00');
      const route = `/finance/bills/${bill.id}`;
      const restore = await allowBillPriceChanges();
      try {
        const edit = await request('PATCH', route, {
          receivableAmount: total, remark: '协商补差', version: bill.version,
        });
        expect(edit.status, JSON.stringify(edit.body)).toBe(200);
        const saved = await loadBillWithItems(bill.id);
        expect(saved.tradeDirection).toBe('RECEIVABLE');
        expect(saved.receivableAmount.toFixed(2)).toBe(total);
        expect(saved.debtAmount.toFixed(2)).toBe(total);
        expect(saved.items.map((item) => [item.tradeDirection, item.amount.toFixed(2)]))
          .toEqual([['PAYABLE', '10.00'], ['RECEIVABLE', debtLine]]);
        const [refund, debt] = saved.items;
        expect(debt.amount.minus(refund.amount).toFixed(2)).toBe(total);
        expect(debt.remark).toBe('欠款：退房前未结清账单');

        const partial = await request('POST', `${route}/settle`, { ...payment, version: saved.version });
        expect(partial.status, JSON.stringify(partial.body)).toBe(200);
        expect(partial.body.data.tradeAmount).toBe('30.00');
        expect(partial.body.data.remark).toBe(`1.【押金】-10.00;2.【欠款】${debtLine}`);
        const paid = await loadBillWithItems(bill.id);
        expect(paid.realAmount.toFixed(2)).toBe('30.00');
        expect(paid.debtAmount.toFixed(2)).toBe(remaining);
        expect(paid.items.map((i) => i.realAmount.toFixed(2))).toEqual(['0.00', '30.00']);
        expect(paid.flowAllocations.map((a) => [a.flowId, a.billItemId, a.allocatedAmount.toFixed(2)]))
          .toEqual([[partial.body.data.id, debt.id, '30.00']]);

        const last = entry === '单笔'
          ? await request('POST', `${route}/settle`, { ...payment, tradeAmount: remaining, version: paid.version })
          : await request('POST', '/finance/bills/batch-settle', {
              billIds: [bill.id], paymentMethodCode: 'cash', transactionAt: payment.transactionAt,
            });
        expect(last.status, JSON.stringify(last.body)).toBe(200);
        const lastId = entry === '单笔' ? last.body.data.id : last.body.data.generatedFlowIds[0];
        const flow = await prisma.withTenant(companyId, (tx) => tx.financeFlowRecord.findUniqueOrThrow({ where: { id: lastId } }));
        expect(flow.tradeAmount.toFixed(2)).toBe(remaining);
        if (entry === '单笔') expect(flow.remark).toBe('1.【押金】-10.00;2.【欠款】95.00');
        const settled = await loadBillWithItems(bill.id);
        expect(settled.billStatus).toBe('SETTLED');
        expect(settled.debtAmount.toFixed(2)).toBe('0.00');
        expect(settled.realAmount.toFixed(2)).toBe(total);
        expect(settled.items.map((i) => i.realAmount.toFixed(2))).toEqual(['10.00', debtLine]);
        expect(settled.flowAllocations).toHaveLength(3);
        const detail = await request('GET', route);
        expect(detail.status).toBe(200);
        expect(detail.body.data.flows).toEqual(expect.arrayContaining([
          expect.objectContaining({ id: partial.body.data.id, billItemId: debt.id, allocatedAmount: '30.00' }),
          expect.objectContaining({ id: lastId, billItemId: debt.id, allocatedAmount: lastDebtAlloc }),
          expect.objectContaining({ id: lastId, billItemId: refund.id, allocatedAmount: '-10.00' }),
        ]));
      } finally {
        await restore();
      }
    });

    it('应付退房单从 10 元改为 15 元，仍调整首行押金、保留欠款', async () => {
      const bill = await approveDepositCheckout('PRICE-REFUND', null, '10.00');
      const restore = await allowBillPriceChanges();
      try {
        const edit = await request('PATCH', `/finance/bills/${bill.id}`, {
          receivableAmount: '15.00', remark: '协商补差', version: bill.version,
        });
        expect(edit.status, JSON.stringify(edit.body)).toBe(200);
        const saved = await loadBillWithItems(bill.id);
        expect(saved.tradeDirection).toBe('PAYABLE');
        expect(saved.receivableAmount.toFixed(2)).toBe('15.00');
        expect(saved.debtAmount.toFixed(2)).toBe('15.00');
        expect(saved.items.map((item) => [item.tradeDirection, item.amount.toFixed(2)]))
          .toEqual([['PAYABLE', '105.00'], ['RECEIVABLE', '90.00']]);
        expect(saved.items.map((item) => item.remark)).toEqual(['押金：押金', '欠款：退房前未结清账单']);
      } finally {
        await restore();
      }
    });

    it.each([
      { key: 'deposit', subjectCode: 'deposit', group: '121', future: false, first: '30.00', second: '60.00' },
      { key: 'remaining_rent', subjectCode: 'rent', group: '121', future: false, first: '15.00', second: '30.00' },
      { key: 'remaining_property_mgmt', subjectCode: 'tenant_mgmt', group: '57', future: false, first: '15.00', second: '30.00' },
      { key: 'extra-refund-0', subjectCode: 'rent', group: '121', future: true, first: '30.00', second: '60.00' },
    ])('$key：收款或红冲使退款行新增、消失或变额时拒绝旧试算，主动改为零仍可提交', async ({
      key, subjectCode, group, future, first, second,
    }) => {
      const { bill } = await createCouponOnlyBill(`REF-${key}`);
      const contract = await prisma.withTenant(companyId, async (tx) => {
        const subject = await tx.feeSubject.findFirstOrThrow({ where: { groupCode: group, subjectCode } });
        await tx.financeBillItem.updateMany({ where: { billId: bill.id }, data: {
          feeSubjectId: subject.id, level1Code: group, level2Code: subjectCode,
        } });
        await tx.financeBill.update({ where: { id: bill.id }, data: {
          billPeriodStart: new Date(future ? '2034-02-01' : '2034-01-01'),
          billPeriodEnd: new Date(future ? '2034-02-28' : '2034-01-30'),
        } });
        return tx.contractTreaty.update({ where: { id: bill.contractId! }, data: { lifecycleVersion: NEW_CONTRACT_LIFECYCLE_VERSION } });
      });
      const route = `/contracts/${contract.id}`;
      const date = '2034-01-15';
      const preview = async () => {
        const trial = await checkoutTrial(route, date);
        // 不提交扣款明细，仅核验退款侧；不能由同时发生的欠款变化代替退款校验。
        trial.settlement.deductLines = [];
        return trial;
      };
      const submit = (trial: CheckoutTrial) => submitTrial(route, date, contract.version, contract.counterpartyNameSnapshot, trial);
      const expectStaleRefund = async (trial: CheckoutTrial) => {
        const res = await submit(trial);
        expect(res.status).toBe(409);
        expect(res.body.error.message).toBe('应退金额已变化，请重新试算后再提交退房');
      };
      const collect = async (amount: string) => {
        const current = await loadBillWithItems(bill.id);
        const res = await request('POST', `/finance/bills/${bill.id}/settle`, {
          ...payment, transactionAt: `${date}T12:00:00.000Z`, tradeAmount: amount, version: current.version,
        });
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        return res.body.data;
      };

      const empty = await preview();
      expect(empty.settlement.refundLines).toEqual([]);
      const flow = await collect('30.00');
      await expectStaleRefund(empty);
      const paid = await preview();
      expect(paid.settlement.refundLines).toMatchObject([{ key, amount: first, manuallyEdited: false }]);

      const reversed = await request('POST', `/finance/flows/${flow.id}/reverse`, { reverseReason: '校验退房试算', version: flow.version });
      expect(reversed.status, JSON.stringify(reversed.body)).toBe(200);
      expect((await preview()).settlement.refundLines).toEqual([]);
      await expectStaleRefund(paid);
      await collect('60.00');
      await expectStaleRefund(paid);

      const fresh = await checkoutTrial(route, date);
      expect(fresh.settlement.refundLines).toMatchObject([{ key, amount: second }]);
      const zeroLine = (line: TenantCheckoutSettlementLine) => ({ ...line, amount: '0.00', manuallyEdited: true });
      fresh.settlement.refundLines = fresh.settlement.refundLines.map(zeroLine);
      fresh.settlement.deductLines = fresh.settlement.deductLines.map(zeroLine);
      expect((await submit(fresh)).status).toBe(200);
      expect(await prisma.withTenant(companyId, (tx) => tx.financeBill.count({
        where: { contractId: contract.id, sourceType: 'CHECKOUT_SETTLEMENT' },
      }))).toBe(0);
    });

    it('人工改过的欠款行保留经办人填写的金额', async () => {
      const room = await createCouponRoom('CHECKOUT-EDITED');
      const contract = await registerAndSignCouponTenant(room.id, '测试-勿用 手改欠款');
      const original = await loadFirstRentBill(contract.id);
      const route = `/contracts/${contract.id}`;
      const date = '2026-11-30';
      const preview = await request('GET', `${route}/checkout-preview?actualCheckoutDate=${date}&checkoutNature=NORMAL`);
      expect(preview.status).toBe(200);
      const { refundLines, deductLines } = preview.body.data.settlement;
      expect(deductLines).toMatchObject([{ key: 'unpaid_debt', amount: '100.00' }]);

      const checkout = await request('POST', `${route}/checkout`, {
        actualCheckoutDate: date, checkoutTypeCode: 'normal_expire', checkoutNature: 'NORMAL', version: contract.version,
        settlementRefundLines: refundLines,
        settlementDeductLines: [{ ...deductLines[0], manuallyEdited: true, amount: '75.00' }],
      });
      expect(checkout.status).toBe(200);
      expect(checkout.body.data.contractStatus).toBe('SETTLED_CLOSED');
      const bill = await prisma.withTenant(companyId, (tx) => tx.financeBill.findFirstOrThrow({
        where: { contractId: contract.id, sourceType: 'CHECKOUT_SETTLEMENT' },
      }));
      expect(bill.tradeDirection).toBe('RECEIVABLE');
      expect(bill.receivableAmount.toFixed(2)).toBe('75.00');
      const remaining = await loadBillWithItems(original.id);
      expect(remaining.billStatus).toBe('PENDING');
      expect(remaining.debtAmount.toFixed(2)).toBe('25.00');
      expect(remaining.items.map((item) => [item.amount.toFixed(2), item.arrearsCarryMoney.toFixed(2)])).toEqual([['100.00', '75.00']]);
      const detail = await request('GET', `/finance/bills/${original.id}`);
      expect(detail.status).toBe(200);
      expect(detail.body.data.items).toMatchObject([{ outstandingAmount: '25.00' }]);
      const settled = await request('POST', `/finance/bills/${original.id}/settle`, {
        ...payment, tradeAmount: '25.00', version: remaining.version,
      });
      expect(settled.status).toBe(200);
      expect((await loadBillWithItems(original.id)).realAmount.toFixed(2)).toBe('25.00');
    });

    it('退房待审期间不能批准现金券，退房通过后按未改动的 100 元欠款结算', async () => {
      const room = await createCouponRoom('COUPON-CHECKOUT');
      const previousGates = await setContractGates({ tenantsBefore: true, tenantsAfter: true, tenantCheckout: true });
      try {
        const checkoutDate = '2026-11-30';
        const registered = await request('POST', '/contracts/register-tenant', {
          ...buildRegisterTenantPayload({ housingId: housingA, roomId: room.id, name: '测试-勿用 退房抵券租客' }),
          leaseStarttime: '2026-11-01', leaseEndtime: checkoutDate, limitYear: 0, limitMonth: 1,
          leasePrice: '100.00', depositMoney: '0.00', generateAllStageBills: false,
        });
        expect(registered.status, JSON.stringify(registered.body)).toBe(201);
        const contractId = registered.body.data.id as string;
        const loadPendingApproval = (bizScene: 'TENANT_BEFORE_SIGN' | 'TENANT_AFTER_SIGN' | 'TENANT_CHECKOUT') =>
          prisma.withTenant(companyId, (tx) => tx.approvalInstance.findFirstOrThrow({
            where: { bizEntityId: contractId, bizEntityType: 'ContractTreaty', bizScene, auditStatus: 'PENDING' },
          }));
        expect((await decide((await loadPendingApproval('TENANT_BEFORE_SIGN')).id)).status).toBe(200);
        const signed = await request('POST', `/contracts/${contractId}/sign`, {
          signMode: 'PAPER_UPLOAD', paperFileUrls: ['https://example.invalid/contract.pdf'],
        });
        expect(signed.status, JSON.stringify(signed.body)).toBe(200);
        expect((await decide((await loadPendingApproval('TENANT_AFTER_SIGN')).id)).status).toBe(200);
        const contract = await request('GET', `/contracts/${contractId}`);
        expect(contract.body.data).toMatchObject({
          contractStatus: 'ACTIVE', beforeAuditStatus: 'APPROVED', afterAuditStatus: 'APPROVED',
        });

        const bill = await loadFirstRentBill(contractId);
        expect(bill.tradeDate.getTime()).toBeLessThan(new Date(checkoutDate).getTime());
        const couponApprovalId = await approveCouponForBill(room.id, bill.id, '退房前十元现金券');
        const couponApproval = await request('GET', `/approvals/${couponApprovalId}`);
        expect(couponApproval.body.data.auditStatus).toBe('PENDING');

        const checkout = await request('POST', `/contracts/${contractId}/checkout`, {
          actualCheckoutDate: checkoutDate, checkoutTypeCode: 'normal_expire', version: contract.body.data.version,
        });
        expect(checkout.status, JSON.stringify(checkout.body)).toBe(200);
        expect(checkout.body.data.contractStatus).toBe('CHECKING_OUT');
        const checkoutApproval = await loadPendingApproval('TENANT_CHECKOUT');
        expect(checkoutApproval.payloadSnapshot).toMatchObject({
          preview: { unpaidBillsTotal: '100.00' },
          tenantV2Settlement: { netRefundOrCollect: '-100.00' },
        });
        const pendingRoom = await prisma.withTenant(companyId, (tx) => tx.room.findUniqueOrThrow({ where: { id: room.id } }));
        expect(pendingRoom.activeContractId).toBe(contractId);
        const before = await loadBillWithItems(bill.id);
        expect(before.billStatus).toBe('PENDING');
        expect(before.receivableAmount.toFixed(2)).toBe('100.00');
        expect(before.debtAmount.toFixed(2)).toBe('100.00');
        expect(before.items.map((item) => [item.level2Code, item.amount.toFixed(2), item.couponMoney.toFixed(2)]))
          .toEqual([['rent', '100.00', '0.00']]);

        await expectCouponConflict(couponApprovalId, '该合同有待审批的退房');
        expect(await loadBillWithItems(bill.id)).toEqual(before);

        const approved = await decide(checkoutApproval.id);
        expect(approved.status, JSON.stringify(approved.body)).toBe(200);
        expect(approved.body.data.auditStatus).toBe('APPROVED');
        const settlements = await prisma.withTenant(companyId, (tx) => tx.financeBill.findMany({
          where: { contractId, sourceType: 'CHECKOUT_SETTLEMENT', deletedAt: null },
        }));
        expect(settlements).toHaveLength(1);
        expect(settlements[0].tradeDirection).toBe('RECEIVABLE');
        expect(settlements[0].receivableAmount.toFixed(2)).toBe('100.00');
        expect(settlements[0].debtAmount.toFixed(2)).toBe(before.debtAmount.toFixed(2));
        const merged = await loadBillWithItems(bill.id);
        expect(merged).toEqual({
          ...before, billStatus: 'SETTLED', receivableAmount: before.receivableAmount.minus('100.00'),
          debtAmount: before.debtAmount.minus('100.00'),
          items: before.items.map((item, index) => ({
            ...item, arrearsCarryMoney: item.arrearsCarryMoney.plus('100.00'), updatedAt: merged.items[index].updatedAt,
          })),
          version: before.version + 1, updatedAt: merged.updatedAt,
        });
      } finally {
        await prisma.withTenant(companyId, (tx) => tx.businessRuleConfig.update({
          where: gateWhere, data: { rulePayload: previousGates },
        }));
      }
    });

    it('退房再签入新租客后，待审现金券不能抵扣原租客的到期欠款', async () => {
      const room = await createCouponRoom('COUPON-NEW-TENANT');
      const firstContract = await registerAndSignCouponTenant(room.id, '测试-勿用 甲租客');
      const bill = await loadFirstRentBill(firstContract.id);
      const approvalId = await approveCouponForBill(room.id, bill.id, '甲租客现金券');

      const checkoutDate = '2026-11-30';
      expect(bill.tradeDate.getTime()).toBeLessThan(new Date(checkoutDate).getTime());
      const checkout = await request('POST', `/contracts/${firstContract.id}/checkout`, {
        actualCheckoutDate: checkoutDate,
        checkoutTypeCode: 'normal_expire',
        version: firstContract.version,
        // 留下未结转的到期欠款，继续验证新租客签入后旧券不能抵扣仍待收的原单。
        settlementDeductLines: [{ key: 'unpaid_debt', feeName: '欠款', amount: '0.00', manuallyEdited: true }],
      });
      expect(checkout.status, JSON.stringify(checkout.body)).toBe(200);
      expect(checkout.body.data.contractStatus).toBe('SETTLED_CLOSED');

      const secondContract = await registerAndSignCouponTenant(room.id, '测试-勿用 乙租客', {
        phone: '13800138101', idCard: makeValidIdCard('11010119900101', '002'),
        leaseStarttime: '2026-12-01', leaseEndtime: '2027-11-30',
      });
      const currentRoom = await prisma.withTenant(companyId, (tx) => tx.room.findUniqueOrThrow({ where: { id: room.id } }));
      expect(currentRoom.activeContractId).toBe(secondContract.id);
      expect(currentRoom.activeContractId).not.toBe(firstContract.id);
      const before = await loadBillWithItems(bill.id);
      expect(before.contractId).toBe(firstContract.id);
      expect(before.billStatus).toBe('PENDING');
      expect(before.receivableAmount.toFixed(2)).toBe('100.00');
      expect(before.debtAmount.toFixed(2)).toBe('100.00');

      await expectCouponConflict(approvalId, '已不属于房间当前租客合同');
      expect(await loadBillWithItems(bill.id)).toEqual(before);
    });

    async function allowBillPriceChanges() {
      const policyWhere = {
        companyId_scopeType_scopeId_ruleDomain_ruleKey: {
          companyId, scopeType: 'COMPANY', scopeId: companyId, ruleDomain: 'FINANCE_POLICY', ruleKey: 'finance_controls',
        },
      } satisfies Prisma.BusinessRuleConfigWhereUniqueInput;
      const originalPolicy = await prisma.withTenant(companyId, async (tx) => {
        const policy = await tx.businessRuleConfig.findUniqueOrThrow({ where: policyWhere });
        await tx.businessRuleConfig.update({
          where: policyWhere, data: { rulePayload: { ...(policy.rulePayload as Prisma.JsonObject), noUpdateMoney: false } },
        });
        return policy.rulePayload as Prisma.InputJsonValue;
      });
      return () => prisma.withTenant(companyId, (tx) => tx.businessRuleConfig.update({
        where: policyWhere, data: { rulePayload: originalPolicy },
      }));
    }

    it('退房结转后红冲重开的租金与门禁卡押金原单，改价后单头和明细待收同为 10 元', async () => {
      const room = await createCouponRoom('测试-勿用-ISSUE220-PRICE');
      const name = `测试-勿用 退房红冲后多明细改价 ${tag}`;
      const date = '2026-11-30';
      const contract = await registerAndSignCouponTenant(room.id, name, {
        leaseEndtime: date, limitYear: 0, limitMonth: 1,
        otherDeposits: [{ costName: '测试-勿用 门禁卡押金', costMethod: 1, costMoney: '20.00' }],
      });
      const original = await loadFirstRentBill(contract.id);
      expect(original.receivableAmount.toFixed(2)).toBe('120.00');
      const billRoute = `/finance/bills/${original.id}`;
      const receipt = await request('POST', `${billRoute}/settle`, {
        ...payment, tradeAmount: '50.00', transactionAt: `${date}T12:00:00.000Z`, version: original.version,
      });
      expect(receipt.status, JSON.stringify(receipt.body)).toBe(200);
      const paid = await loadBillWithItems(original.id);
      expect(Object.fromEntries(paid.items.map((item) => [item.level2Code, item.realAmount.toFixed(2)])))
        .toEqual({ rent: '30.00', deposit: '20.00' });

      const contractRoute = `/contracts/${contract.id}`;
      const trial = await checkoutTrial(contractRoute, date);
      expect(trial.settlement).toMatchObject({
        refundLines: [{ key: 'deposit', amount: '20.00' }], deductLines: [{ key: 'unpaid_debt', amount: '70.00' }],
      });
      trial.settlement.refundLines = trial.settlement.refundLines.map((line) => ({
        ...line, amount: '0.00', manuallyEdited: true,
      }));
      const checkout = await submitTrial(contractRoute, date, contract.version, name, trial);
      expect(checkout.status, JSON.stringify(checkout.body)).toBe(200);
      expect(checkout.body.data.contractStatus).toBe('SETTLED_CLOSED');
      const settlement = await prisma.withTenant(companyId, (tx) => tx.financeBill.findFirstOrThrow({
        where: { contractId: contract.id, sourceType: 'CHECKOUT_SETTLEMENT' },
      }));
      expect(settlement.debtAmount.toFixed(2)).toBe('70.00');

      const flow = receipt.body.data;
      const reversal = await request('POST', `/finance/flows/${flow.id}/reverse`, {
        reverseReason: '测试-勿用 红冲原单租金及门禁卡押金', version: flow.version,
      });
      expect(reversal.status, JSON.stringify(reversal.body)).toBe(200);
      const beforeEdit = await request('GET', billRoute);
      expect(beforeEdit.status).toBe(200);
      const itemBalances = (items: { level2Code: string; outstandingAmount: string }[]) =>
        Object.fromEntries(items.map((item) => [item.level2Code, item.outstandingAmount]));
      expect(beforeEdit.body.data.debtAmount).toBe('50.00');
      expect(itemBalances(beforeEdit.body.data.items)).toEqual({ rent: '30.00', deposit: '20.00' });

      const restore = await allowBillPriceChanges();
      try {
        const edited = await request('PATCH', billRoute, { receivableAmount: '10.00', version: beforeEdit.body.data.version });
        expect(edited.status, JSON.stringify(edited.body)).toBe(200);
        expect(edited.body.data).toMatchObject({ receivableAmount: '10.00', debtAmount: '10.00' });
      } finally {
        await restore();
      }

      const saved = await loadBillWithItems(original.id);
      expect(Object.fromEntries(saved.items.map((item) => [item.level2Code, item.arrearsCarryMoney.toFixed(2)])))
        .toEqual({ rent: '70.00', deposit: '0.00' });
      const savedOutstanding = saved.items.reduce(
        (total, item) => addMoney(total, subMoney(subMoney(item.amount, item.arrearsCarryMoney), item.realAmount)), '0.00',
      );
      expect(savedOutstanding).toBe(saved.debtAmount.toFixed(2));
      const detail = await request('GET', billRoute);
      expect(detail.status).toBe(200);
      expect(detail.body.data.items).toHaveLength(2);
      const balances = itemBalances(detail.body.data.items);
      expect(addMoney(balances.rent, balances.deposit)).toBe('10.00');
      expect(detail.body.data.debtAmount).toBe('10.00');
      const roomDetail = await request('GET', `/qft-replica/rooms/${room.id}/detail-modal`);
      expect(roomDetail.status).toBe(200);
      expect(roomDetail.body.data.tenantBills).toContainEqual(expect.objectContaining({
        id: original.id, receivableAmount: '10.00', rentReceivable: balances.rent, depositReceivable: balances.deposit,
      }));
      expect(roomDetail.body.data.billToolbarSummary).toMatchObject({ totalReceivable: '80.00', unreceived: '80.00' });
    });

    it('待审期间改为零欠款坏账后，批准失败且账单与明细完整保留', async () => {
      const { bill, roomId } = await createCouponOnlyBill('COUPON-BAD-DEBT');
      const settled = await request('POST', `/finance/bills/${bill.id}/settle`, {
        ...payment, tradeAmount: '90.00', version: bill.version,
      });
      expect(settled.status).toBe(200);
      const partial = await loadBillWithItems(bill.id);
      expect(partial.realAmount.toFixed(2)).toBe('90.00');
      expect(partial.debtAmount.toFixed(2)).toBe('10.00');
      const approvalId = await approveCouponForBill(roomId, bill.id, '改坏账前现金券');

      const restore = await allowBillPriceChanges();
      try {
        const modified = await request('PATCH', `/finance/bills/${bill.id}`, {
          receivableAmount: '90.00', isBadDebt: true, version: partial.version,
        });
        expect(modified.status, JSON.stringify(modified.body)).toBe(200);
      } finally {
        await restore();
      }
      const before = await loadBillWithItems(bill.id);
      expect(before).toMatchObject({ billStatus: 'BAD_DEBT', isBadDebt: true });
      expect(before.receivableAmount.toFixed(2)).toBe('90.00');
      expect(before.realAmount.toFixed(2)).toBe('90.00');
      expect(before.debtAmount.toFixed(2)).toBe('0.00');

      await expectCouponConflict(approvalId, '没有可抵扣的剩余租金待收额');
      expect(await loadBillWithItems(bill.id)).toEqual(before);
    });

    it.each([
      { code: 'ZERO', firstCoupon: '100.00', rentDebt: '0.00', receivable: '50.00' },
      { code: 'LIMIT', firstCoupon: '95.00', rentDebt: '5.00', receivable: '55.00' },
    ])('首期租金只剩 $rentDebt 元时，现金券不占用同单 50 元门禁卡押金', async ({ code, firstCoupon, rentDebt, receivable }) => {
      const room = await createCouponRoom(`COUPON-DEPOSIT-${code}`);
      const contract = await registerAndSignCouponTenant(room.id, '测试-勿用 门禁卡押金', {
        couponAmount: firstCoupon,
        otherDeposits: [{ costName: '门禁卡押金', costMethod: 1, costMoney: '50.00' }],
      });
      const bill = await loadFirstRentBill(contract.id);
      const before = await loadBillWithItems(bill.id);
      const items = (rows: typeof before.items) => Object.fromEntries(rows.map((item) => [
        item.level2Code, [item.amount.toFixed(2), item.couponMoney.toFixed(2)],
      ]));
      expect(before.items).toHaveLength(2);
      expect(items(before.items)).toEqual({ rent: [rentDebt, firstCoupon], deposit: ['50.00', '0.00'] });
      const profile = await request('GET', `/rooms/${room.id}/profile`);
      expect(profile.status).toBe(200);
      expect(profile.body.data.tenantBills).toContainEqual(expect.objectContaining({
        id: bill.id, contractId: contract.id, hasRentItem: true, debtAmount: receivable, rentDebtAmount: rentDebt,
      }));

      const approvalId = await approveCouponForBill(room.id, bill.id, '首期后十元券');
      if (rentDebt === '0.00') {
        await expectCouponConflict(approvalId, '没有可抵扣的剩余租金待收额');
        expect(await loadBillWithItems(bill.id)).toEqual(before);
      } else {
        const decision = await decide(approvalId);
        expect(decision.status).toBe(200);
        expect(decision.body.data.auditStatus).toBe('APPROVED');
        const after = await loadBillWithItems(bill.id);
        expect(after.receivableAmount.toFixed(2)).toBe('50.00');
        expect(after.debtAmount.toFixed(2)).toBe('50.00');
        expect(after.billStatus).toBe('PENDING');
        expect(after.items).toHaveLength(2);
        expect(items(after.items)).toEqual({ rent: ['0.00', '100.00'], deposit: ['50.00', '0.00'] });
      }
    });

    it('手工账单按已有优惠和实收计算租金待收，押金明细不变', async () => {
      const { bill, roomId } = await createCouponOnlyBill('COUPON-GROSS');
      await prisma.withTenant(companyId, async (tx) => {
        const deposit = await tx.feeSubject.findFirstOrThrow({ where: { groupCode: '121', subjectCode: 'deposit' } });
        await tx.financeBill.update({ where: { id: bill.id }, data: {
          sourceType: 'MANUAL_ENTRY', receivableAmount: '60.00', realAmount: '5.00', debtAmount: '55.00', billStatus: 'PARTIAL',
          items: {
            updateMany: { where: { level2Code: 'rent' }, data: { couponMoney: '90.00', realAmount: '5.00' } },
            create: {
              companyId, billItemCode: `${tag}-COUPON-GROSS-DEPOSIT`, feeSubjectId: deposit.id,
              level1Code: deposit.groupCode, level2Code: deposit.subjectCode,
              tradeDirection: 'RECEIVABLE', itemTradeDate: bill.tradeDate, amount: '50.00',
            },
          },
        } });
      });
      const approvalId = await approveCouponForBill(roomId, bill.id, '手工账单十元券');
      expect((await decide(approvalId)).status).toBe(200);
      const after = await loadBillWithItems(bill.id);
      expect(after.receivableAmount.toFixed(2)).toBe('55.00');
      expect(after.realAmount.toFixed(2)).toBe('5.00');
      expect(after.debtAmount.toFixed(2)).toBe('50.00');
      expect(after.billStatus).toBe('PARTIAL');
      const rentItem = after.items.find((item) => item.level2Code === 'rent');
      const depositItem = after.items.find((item) => item.level2Code === 'deposit');
      expect(rentItem?.amount.toFixed(2)).toBe('100.00');
      expect(rentItem?.couponMoney.toFixed(2)).toBe('95.00');
      expect(depositItem?.amount.toFixed(2)).toBe('50.00');
      expect(depositItem?.couponMoney.toFixed(2)).toBe('0.00');
    });

    it('抵券批准时目标账单已转到乙店，甲店审批不得改写乙店账单', async () => {
      const transferSetup = await prisma.withTenant(companyId, async (tx) => {
        const baseHousing = await tx.housing.findUniqueOrThrow({ where: { id: housingA } });
        const housing = await tx.housing.create({
          data: {
            companyId, storeId: storeA, communityId: baseHousing.communityId, businessType: 'WHOLE',
            houseCode: `${tag}-HT`, doorNumber: '9栋901',
          },
        });
        const room = await tx.room.create({
          data: {
            companyId, storeId: storeA, housingId: housing.id, businessType: 'WHOLE',
            houseCode: `${tag}-HT-R`, roomNumber: '901', pricingAmount: '2000.00', leaseState: 'LEASED',
          },
        });
        return { housingId: housing.id, roomId: room.id };
      });
      couponFixtures.push(transferSetup);
      const { bill } = await createCouponOnlyBill('COUPON-TRANSFER', transferSetup);
      const approvalId = await approveCouponForBill(transferSetup.roomId, bill.id, '转店前现金券');
      const originalPrefix = await prisma.withTenant(companyId, async (tx) => {
        const { houseCodePrefix } = await tx.storeFront.findUniqueOrThrow({
          where: { id: storeB }, select: { houseCodePrefix: true },
        });
        await tx.storeFront.update({ where: { id: storeB }, data: { houseCodePrefix: `${tag}B` } });
        return houseCodePrefix;
      });
      try {
        const transfer = await request('POST', '/housings/transfer-store', {
          transferType: 1,
          businessType: 'WHOLE',
          beforeStoreId: storeA,
          afterStoreId: storeB,
          housingIds: [transferSetup.housingId],
        });
        expect(transfer.status).toBe(200);
      } finally {
        await prisma.withTenant(companyId, (tx) => tx.storeFront.update({
          where: { id: storeB }, data: { houseCodePrefix: originalPrefix },
        }));
      }
      await selectWorkContext({ mode: 'STORE', storeId: storeA });

      const decision = await decide(approvalId);
      expect(decision.status).toBe(409);
      expect(decision.body.error.message).toContain('当前门店范围');
      const saved = await prisma.withTenant(companyId, async (tx) => ({
        bill: await tx.financeBill.findUniqueOrThrow({ where: { id: bill.id }, include: { items: true } }),
        approval: await tx.approvalInstance.findUniqueOrThrow({ where: { id: approvalId } }),
      }));
      expect(saved.bill.storeId).toBe(storeB);
      expect(saved.bill.receivableAmount.toFixed(2)).toBe('100.00');
      expect(saved.bill.debtAmount.toFixed(2)).toBe('100.00');
      expect(saved.bill.items[0]!.couponMoney.toFixed(2)).toBe('0.00');
      expect(saved.approval.auditStatus).toBe('PENDING');
    });

    it('抵券批准遵守目标账单合同的租前审核限制', async () => {
      const room = await createCouponRoom('COUPON-AUDIT');
      const contract = await prisma.withTenant(companyId, async (tx) => {
        const created = await tx.contractTreaty.create({ data: {
          companyId,
          contractNo: `${tag}-AUDIT-CONTRACT`,
          rentType: 'TENANT_RECEIVABLE',
          businessType: 'WHOLE',
          contractType: 'PAPER_ARCHIVE',
          storeId: storeA,
          housingId: housingA,
          roomId: room.id,
          lifecycleVersion: NEW_CONTRACT_LIFECYCLE_VERSION,
          contractStatus: 'PENDING_BEFORE_AUDIT',
          beforeAuditStatus: 'PENDING',
          propertyAddressSnapshot: '审核验证小区 1栋101',
          houseCodeSnapshot: `${tag}-AUDIT-H`,
          roomNumberSnapshot: '101',
          counterpartyNameSnapshot: '测试-勿用 待前审租客',
          counterpartyPhoneEncrypted: encryptPii('13900000000'),
          counterpartyPhoneHash: hmacBlindIndex('13900000000'),
          counterpartyPhoneMasked: '139****0000',
          contractStart: new Date('2034-01-01'),
          contractEnd: new Date('2034-12-31'),
          rentPrice: '100.00',
        } });
        await tx.room.update({ where: { id: room.id }, data: { activeContractId: created.id } });
        return created;
      });
      const { bill } = await createCouponOnlyBill('COUPON-AUDIT', {
        roomId: room.id, contractId: contract.id,
      });
      const approvalId = await approveCouponForBill(room.id, bill.id, '待前审现金券');

      const decision = await decide(approvalId);
      expect(decision.status).toBe(409);
      expect(decision.body.error.message).toContain('租前审核');
      const saved = await prisma.withTenant(companyId, async (tx) => ({
        bill: await tx.financeBill.findUniqueOrThrow({ where: { id: bill.id }, include: { items: true } }),
        approval: await tx.approvalInstance.findUniqueOrThrow({ where: { id: approvalId } }),
      }));
      expect(saved.bill.receivableAmount.toFixed(2)).toBe('100.00');
      expect(saved.bill.debtAmount.toFixed(2)).toBe('100.00');
      expect(saved.bill.items[0]!.couponMoney.toFixed(2)).toBe('0.00');
      expect(saved.approval.auditStatus).toBe('PENDING');
    });

    it('待审期间账单已结清时，抵券审批不得写成通过且不得改动已结清账单', async () => {
      const { bill, roomId } = await createCouponOnlyBill('COUPON-SETTLED');
      const approvalId = await approveCouponForBill(roomId, bill.id, '结清后现金券');

      const settled = await request('POST', `/finance/bills/${bill.id}/settle`, {
        paymentMethodCode: 'cash',
        tradeAmount: '100.00',
        evidencePictureUrls: ['https://example.invalid/receipt'],
        transactionAt: '2034-01-02T12:00:00.000Z',
        version: bill.version,
      });
      expect(settled.status).toBe(200);

      const decision = await decide(approvalId);
      expect(decision.status).toBe(409);
      expect(decision.body.error.message).toContain('已结清');
      const saved = await prisma.withTenant(companyId, async (tx) => ({
        bill: await tx.financeBill.findUniqueOrThrow({ where: { id: bill.id }, include: { items: true } }),
        approval: await tx.approvalInstance.findUniqueOrThrow({ where: { id: approvalId } }),
      }));
      expect(saved.bill.billStatus).toBe('SETTLED');
      expect(saved.bill.realAmount.toFixed(2)).toBe('100.00');
      expect(saved.bill.debtAmount.toFixed(2)).toBe('0.00');
      expect(saved.bill.items[0]!.couponMoney.toFixed(2)).toBe('0.00');
      expect(saved.approval.auditStatus).toBe('PENDING');
    });

  });

});

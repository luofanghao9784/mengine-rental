import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import * as XLSX from 'xlsx';
import { AUTH_CODES } from '@mengine/contracts';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { encryptPii, hashPassword, hmacBlindIndex } from '@mengine/domain-rules';
import type { SwitchWorkContextRequest, WorkContextDto, WorkContextOptionsDto } from '@mengine/contracts';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

describe('多门店工作上下文 API', () => {
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  let adminToken: string;
  let refreshToken: string;
  let testPositionId: string;
  let testToken: string;
  let storeA: string;
  let storeB: string;
  let foreignStore: string;
  let targetCity: string;
  let communityId: string;
  let feeSubjectId: string;
  let groupB: string;
  const flowIds = new Map<string, string>();
  const reserveIds = new Map<string, string>();
  const companyId = DEMO_IDS.companyAlpha;
  const otherCompanyId = DEMO_IDS.companyBeta;
  const tag = `测试-${randomUUID().slice(0, 8)}`;
  const day = new Date('2032-01-01');

  const lists = [
    '/housings',
    '/rooms',
    '/contracts?rentType=TENANT_RECEIVABLE',
    '/contracts?rentType=LANDLORD_PAYABLE',
    '/finance/bills',
    '/finance/flows',
    '/finance/payouts',
    '/crm/reserve-housings',
    '/crm/reserve-customers',
    '/work-orders',
    '/iot/devices',
  ];

  async function request(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    route: string,
    payload?: Record<string, unknown>,
    token = adminToken,
  ) {
    const response = await app.inject({
      method,
      url: `/api/v1${route}`,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'idempotency-key': randomUUID() },
      payload,
    });
    return { status: response.statusCode, body: response.body ? response.json() : undefined };
  }

  async function select(selection: SwitchWorkContextRequest) {
    const response = await request('PUT', '/auth/work-context', selection);
    expect(response.status).toBe(200);
    return response.body.data as WorkContextOptionsDto;
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(TenantPrismaService);

    await prisma.withTenant(companyId, async (tx) => {
      const city = await tx.companyCity.create({
        data: { companyId, cityCode: tag, cityName: '演示市' },
      });
      targetCity = city.id;
      const community = await tx.propertyCommunity.create({
        data: { companyId, cityId: targetCity, communityName: '测试小区', address: '演示地址' },
      });
      communityId = community.id;
      const subject = await tx.feeSubject.findFirstOrThrow({ where: { tradeDirection: 'RECEIVABLE' } });
      feeSubjectId = subject.id;
      const vendor = await tx.iotVendorAccount.findFirstOrThrow();
      const stores = [];
      for (const [index, name] of ['测试一店', '测试二店'].entries()) {
        const code = `${tag}-${index}`;
        const store = await tx.storeFront.create({
          data: { companyId, cityId: targetCity, storeCode: code, storeName: name },
        });
        stores.push(store.id);
        const storeKey = { companyId, storeId: store.id };
        const property = { ...storeKey, businessType: 'WHOLE' as const, houseCode: code };
        const housing = await tx.housing.create({
          data: { ...property, communityId: community.id, doorNumber: `测试房门${index}` },
        });
        const room = await tx.room.create({
          data: { ...property, housingId: housing.id, roomNumber: '测试间', pricingAmount: '31.41' },
        });
        for (const rentType of ['TENANT_RECEIVABLE', 'LANDLORD_PAYABLE'] as const) {
          await tx.contractTreaty.create({
            data: {
              ...storeKey, housingId: housing.id, roomId: room.id, businessType: 'WHOLE',
              contractNo: `${code}-${rentType}`, contractType: 'PAPER_ARCHIVE', rentType,
              propertyAddressSnapshot: '演示地址', houseCodeSnapshot: code,
              counterpartyNameSnapshot: '测试客户', counterpartyPhoneEncrypted: encryptPii('00000000000'),
              counterpartyPhoneHash: hmacBlindIndex('00000000000'), counterpartyPhoneMasked: '000****0000',
              contractStart: day, contractEnd: new Date('2032-12-31'), rentPrice: '31.41',
            },
          });
        }
        await tx.financeBill.create({
          data: {
            ...storeKey, roomId: room.id, housingId: housing.id, billCode: code,
            tradeDirection: 'RECEIVABLE', sourceType: 'MANUAL_ENTRY',
            counterpartyType: 'TENANT', counterpartyName: '测试客户',
            tradeDate: day, receivableAmount: '31.41', debtAmount: '31.41',
          },
        });
        const flow = await tx.financeFlowRecord.create({
          data: {
            ...storeKey, serialNumber: code, tradeDirection: 'PAYABLE',
            paymentMethodCode: 'TEST', tradeAmount: '12.34', transactionAt: day,
          },
        });
        flowIds.set(store.id, flow.id);
        await tx.entrustPayoutOrder.create({
          data: {
            ...storeKey, financeFlowId: flow.id, walletId: DEMO_IDS.walletAlpha, orderNo: code,
            shouldAmount: '12.34', finalNetAmount: '12.34', payeeName: '测试收款人',
            bankAccountEncrypted: encryptPii('00000000'), bankAccountMasked: '****0000', bankName: '测试银行',
          },
        });
        const reserve = await tx.reserveHousing.create({
          data: { ...storeKey, businessType: 'WHOLE', propertyAddress: '演示储备地址' },
        });
        reserveIds.set(store.id, reserve.id);
        await tx.reserveCustomer.create({ data: { ...storeKey, clientSurname: '测试客源' } });
        await tx.repairWorkOrder.create({
          data: { ...storeKey, roomId: room.id, orderNo: code, description: '测试维修' },
        });
        await tx.patrolTask.create({
          data: {
            ...storeKey, roomId: room.id, housingId: housing.id, taskNo: code, scheduledDate: day,
            roomAddress: '演示巡房地址', storeName: name, inspectorName: '测试巡房员',
          },
        });
        await tx.smartDevice.create({
          data: {
            ...storeKey, roomId: room.id, vendorAccountId: vendor.id, brandId: vendor.brandId,
            brandNo: vendor.brandNo, deviceType: 'SMART_LOCK', deviceSerialNo: code,
          },
        });
      }
      [storeA, storeB] = stores;
      const group = await tx.storeGroup.create({ data: { companyId, storeId: storeB, groupName: '测试白名单分组' } });
      groupB = group.id;
      await tx.reserveHousing.update({ where: { id: reserveIds.get(storeB) }, data: { groupId: groupB } });
    });
    await prisma.withTenant(otherCompanyId, async (tx) => {
      const store = await tx.storeFront.create({
        data: { companyId: otherCompanyId, cityId: DEMO_IDS.cityShenzhen, storeCode: tag, storeName: '异公司测试店' },
      });
      foreignStore = store.id;
      await tx.reserveHousing.create({
        data: { companyId: otherCompanyId, storeId: foreignStore, businessType: 'WHOLE', propertyAddress: tag },
      });
    });

    const account = `work-${randomUUID().slice(0, 8)}@example.invalid`;
    const password = 'TestWorkContext123!';
    const user = await prisma.runtime.userAccount.create({
      data: {
        username: account, realName: '测试员工', phoneEncrypted: encryptPii('00000000000'),
        phoneHash: hmacBlindIndex(account), phoneMasked: '000****0000', passwordHash: hashPassword(password),
      },
    });
    testPositionId = await prisma.withTenant(companyId, async (tx) => {
      const position = await tx.positionRole.create({
        data: { companyId, roleCode: tag, roleName: '测试职位', dataRange: 'SELF' },
      });
      await tx.companyMember.create({
        data: {
          companyId, userId: user.id, positionId: position.id, storeId: storeA,
          userNumber: tag, displayName: user.realName,
        },
      });
      return position.id;
    });
    const testLogin = await request('POST', '/auth/login', { account, password, companyId });
    expect(testLogin.status).toBe(200);
    testToken = testLogin.body.data.tokens.accessToken;

    const login = await request('POST', '/auth/login', {
      account: 'admin@demo.local', password: 'DemoPass123!', companyId,
    });
    expect(login.status).toBe(200);
    adminToken = login.body.data.tokens.accessToken;
    refreshToken = login.body.data.tokens.refreshToken;
  });

  afterAll(async () => {
    await app?.close();
  });

  it('切换后各业务列表、汇总和分页按同一工作范围查询，主店保持不变', async () => {
    const before = await request('GET', '/auth/me');
    const mainStore = before.body.data.storeId as string;
    expect(before.body.data.workContext).toEqual({
      workScopeMode: 'STORE', currentWorkCityId: DEMO_IDS.cityShanghai, currentWorkStoreId: mainStore,
    });

    const { context } = await select({ mode: 'STORE', storeId: storeA });
    const me = await request('GET', '/auth/me');
    expect(me.body.data.workContext as WorkContextDto).toEqual(context);
    expect(me.body.data.storeId).toBe(mainStore);
    const member = await prisma.withTenant(companyId, (tx) =>
      tx.companyMember.findUniqueOrThrow({ where: { id: me.body.data.memberId } }),
    );
    expect(member.storeId).toBe(mainStore);
    expect((await request('GET', '/auth/work-context/stores')).body.data.map((store: { id: string }) => store.id))
      .toEqual([storeA]);

    for (const route of lists) {
      const result = await request('GET', route);
      expect(result.status, route).toBe(200);
      expect(result.body.data, route).toHaveLength(1);
      expect(result.body.meta.pagination.total, route).toBe(1);
    }
    const refreshed = await request('POST', '/auth/refresh', { refreshToken });
    expect(refreshed.status).toBe(200);
    adminToken = refreshed.body.data.accessToken;
    expect((await request('GET', '/auth/me')).body.data.workContext).toEqual(context);

    const firstRoom = await request('GET', '/rooms');
    expect(firstRoom.body.data[0].storeId).toBe(storeA);
    expect((await request('GET', '/rooms/statistics')).body.data.totalRooms).toBe(1);
    expect((await request('GET', '/contracts/summary-counts?rentType=TENANT_RECEIVABLE')).body.data.allCount).toBe(1);
    expect((await request('GET', '/work-orders/summary')).body.data.total).toBe(1);
    expect((await request('GET', '/patrol/overview')).body.data.summary.totalTasks).toBe(1);
    expect((await request('GET', '/finance/arrears')).body.data.summary.totalCount).toBe(1);
    expect((await request('GET', `/rooms?storeId=${storeB}`)).status).toBe(403);

    await select({ mode: 'CITY', cityId: targetCity });
    const options = (await request('GET', '/auth/work-context/stores')).body.data as Array<{ id: string }>;
    expect(new Set(options.map((store) => store.id))).toEqual(new Set([storeA, storeB]));
    expect((await request('GET', '/rooms/statistics')).body.data.totalRooms).toBe(2);
    const secondPage = await request('GET', '/rooms?page=2&pageSize=1');
    expect(secondPage.body.meta.pagination.total).toBe(2);
    expect(secondPage.body.data).toHaveLength(1);
    expect((await request('GET', `/finance/bills?storeId=${storeB}`)).body.meta.pagination.total).toBe(1);
    expect((await request('GET', '/finance/payouts/summary')).body.data.totalCount).toBe(2);
    expect((await request('GET', '/patrol/overview')).body.data.summary.totalTasks).toBe(2);
    expect((await request('GET', '/finance/arrears')).body.data.summary.totalCount).toBe(2);

    await select({ mode: 'COMPANY' });
    expect((await request('GET', '/rooms/statistics')).body.data.totalRooms).toBeGreaterThan(2);
  });

  it('本人、分组和单店职位只能选授权门店，城市和公司职位可按各自范围切换', async () => {
    for (const dataRange of ['SELF', 'GROUP', 'STORE', 'CITY', 'COMPANY'] as const) {
      await prisma.withTenant(companyId, (tx) => tx.positionRole.update({
        where: { id: testPositionId },
        data: { dataRange },
      }));
      const options = (await request('GET', '/auth/work-context', undefined, testToken)).body.data as WorkContextOptionsDto;
      expect(options.stores.some((store) => store.id === foreignStore)).toBe(false);
      const canSelectCity = dataRange === 'CITY' || dataRange === 'COMPANY';
      expect(options.stores.some((store) => store.id === storeB)).toBe(canSelectCity);
      const store = await request('PUT', '/auth/work-context', { mode: 'STORE', storeId: storeB }, testToken);
      const city = await request('PUT', '/auth/work-context', { mode: 'CITY', cityId: targetCity }, testToken);
      const company = await request('PUT', '/auth/work-context', { mode: 'COMPANY' }, testToken);
      expect(store.status, dataRange).toBe(canSelectCity ? 200 : 403);
      expect(city.status, dataRange).toBe(canSelectCity ? 200 : 403);
      expect(company.status, dataRange).toBe(dataRange === 'COMPANY' ? 200 : 403);
    }
  });

  it.each(['城市', '分组'] as const)('%s白名单按授权粒度限制门店记录的读写', async (kind) => {
    await prisma.withTenant(companyId, async (tx) => {
      await tx.positionRole.update({ where: { id: testPositionId }, data: { dataRange: 'STORE' } });
      const policy = {
        canSeeCityIds: kind === '城市' ? [targetCity] : [],
        canSeeStoreGroupIds: kind === '分组' ? [groupB] : [],
      };
      await tx.visibleRangePolicy.upsert({
        where: { positionId: testPositionId },
        create: { companyId, positionId: testPositionId, ...policy },
        update: policy,
      });
      const codes = [AUTH_CODES.LEASE_HOUSING_VIEW, AUTH_CODES.LEASE_HOUSING_WRITE, AUTH_CODES.FINANCE_BILL_CREATE];
      const permissions = await tx.platformPermissionCatalog.findMany({ where: { authCode: { in: codes } } });
      expect(permissions).toHaveLength(codes.length);
      await tx.positionPermission.createMany({
        data: permissions.map(({ id, authCode }) => ({ companyId, positionId: testPositionId, permissionId: id, authCode })),
        skipDuplicates: true,
      });
    });

    const route = '/crm/reserve-housings';
    const linkedId = reserveIds.get(storeB);
    const unlisted = await prisma.withTenant(companyId, async (tx) => {
      const group = await tx.storeGroup.create({
        data: { companyId, storeId: storeB, groupName: `测试非白名单分组-${kind}` },
      });
      return tx.reserveHousing.create({
        data: {
          companyId, storeId: storeB, groupId: group.id,
          businessType: 'WHOLE', propertyAddress: '测试非白名单分组地址',
          deletedAt: kind === '城市' ? new Date() : null,
        },
      });
    });
    expect((await request('PUT', '/auth/work-context', { mode: 'STORE', storeId: storeB }, testToken)).status).toBe(200);
    const list = await request('GET', route, undefined, testToken);
    expect(list.status).toBe(200);
    expect(list.body.data.map((row: { id: string }) => row.id)).toEqual([linkedId]);
    expect((await request('PATCH', `${route}/${linkedId}`, { propertyAddress: '测试白名单修改地址' }, testToken)).status).toBe(200);

    const registration = {
      businessType: 'WHOLE', plateType: 'PRIVATE', propertyAddress: '测试白名单默认登记地址',
    };
    if (kind === '城市') {
      const created = await request('POST', route, registration, testToken);
      expect(created.status).toBe(201);
      expect(created.body.data.storeId).toBe(storeB);
      const after = await request('GET', route, undefined, testToken);
      expect(after.body.data.map((row: { id: string }) => row.id)).toContain(created.body.data.id);
      expect((await request('DELETE', `${route}/${created.body.data.id}`, undefined, testToken)).status).toBe(204);
    } else {
      expect((await request('POST', route, { ...registration, storeId: storeB }, testToken)).status).toBe(403);
      expect((await request('POST', route, registration, testToken)).status).toBe(403);
      const bill = {
        sourceType: 'MANUAL_ENTRY', tradeDirection: 'RECEIVABLE',
        counterpartyType: 'TENANT', counterpartyName: '测试白名单客户', tradeDate: '2032-01-01',
        items: [{ feeSubjectId, itemTradeDate: '2032-01-01', amount: '12.34' }],
      };
      expect((await request('POST', '/finance/bills', { ...bill, storeId: storeB }, testToken)).status).toBe(403);
      expect((await request('POST', '/finance/bills', bill, testToken)).status).toBe(403);
    }

    expect((await request('DELETE', `${route}/${reserveIds.get(storeA)}`, undefined, testToken)).status).toBe(404);
    expect((await request('DELETE', `${route}/${unlisted.id}`, undefined, testToken)).status).toBe(404);
    expect((await request('GET', `${route}?storeId=${storeA}`, undefined, testToken)).status).toBe(403);
    const mainStore = (await request('GET', '/auth/me')).body.data.storeId;
    expect((await request('PUT', '/auth/work-context', { mode: 'STORE', storeId: mainStore }, testToken)).status).toBe(403);
  });

  it('财务和巡房导出按门店筛选，并拒绝工作范围外的门店', async () => {
    const exports = [
      '/finance/payouts/export',
      '/finance/bills/export',
      '/finance/flows/export',
      '/patrol/tasks/export',
    ];
    await select({ mode: 'CITY', cityId: targetCity });
    for (const route of exports) {
      const filtered = await app.inject({
        method: 'GET', url: `/api/v1${route}?storeId=${storeA}`,
        headers: { authorization: `Bearer ${adminToken}` },
      });
      expect(filtered.statusCode, route).toBe(200);
      const workbook = XLSX.read(filtered.rawPayload, { type: 'buffer' });
      const rows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { header: 1 });
      expect(rows, route).toHaveLength(2);
      expect(JSON.stringify(rows), route).toContain(`${tag}-0`);
      expect(JSON.stringify(rows), route).not.toContain(`${tag}-1`);
    }
    await select({ mode: 'STORE', storeId: storeA });
    for (const route of [
      ...exports,
      '/rooms/export',
      '/contracts/export?rentType=TENANT_RECEIVABLE',
      '/decorate-reports/export',
      '/assets/export',
      '/goods-work-orders/export',
    ]) {
      const separator = route.includes('?') ? '&' : '?';
      expect((await request('GET', `${route}${separator}storeId=${storeB}`)).status, route).toBe(403);
    }
  });

  it('代付可省略门店，显式门店受工作范围和流水归属约束', async () => {
    await select({ mode: 'STORE', storeId: storeB });
    const input = {
      financeFlowId: flowIds.get(storeB), walletId: DEMO_IDS.walletAlpha,
      publicTag: 'PRIVATE_PERSON', shouldAmount: '12.34', platformFee: '0.00', channelFee: '0.00',
      payeeName: '测试代付收款人', bankAccountNo: '00000000', bankName: '测试银行',
    };
    const created = await request('POST', '/finance/payouts', input);
    expect(created.status).toBe(201);
    const saved = await prisma.withTenant(companyId, (tx) => tx.entrustPayoutOrder.findUniqueOrThrow({
      where: { id: created.body.data.id },
    }));
    expect(saved.storeId).toBe(storeB);
    expect((await request('POST', '/finance/payouts', { ...input, storeId: storeA })).status).toBe(403);
    expect((await request('POST', '/finance/payouts', { ...input, financeFlowId: flowIds.get(storeA) })).status).toBe(403);

    await select({ mode: 'CITY', cityId: targetCity });
    expect((await request('POST', '/finance/payouts', { ...input, storeId: storeA })).status).toBe(400);
    expect((await request('POST', '/finance/payouts', { ...input, storeId: storeB })).status).toBe(201);

    const otherStoreBill = await request('POST', '/finance/bills', {
      storeId: storeA, sourceType: 'MANUAL_ENTRY', tradeDirection: 'RECEIVABLE',
      counterpartyType: 'TENANT', counterpartyName: '测试流水关联人', tradeDate: '2032-01-01',
      items: [{ feeSubjectId, itemTradeDate: '2032-01-01', amount: '12.34' }],
    });
    expect(otherStoreBill.status).toBe(201);
    await prisma.withTenant(companyId, async (tx) => {
      const item = await tx.financeBillItem.findFirstOrThrow({ where: { billId: otherStoreBill.body.data.id } });
      await tx.financeFlowAllocation.create({
        data: { companyId, flowId: saved.financeFlowId, billId: item.billId, billItemId: item.id, allocatedAmount: '12.34' },
      });
    });
    expect((await request('POST', '/finance/payouts', { ...input, storeId: storeB })).status).toBe(400);
  });

  it('新登记和记账归属当前门店，跨公司切换和读写仍被拒绝', async () => {
    const options = await select({ mode: 'STORE', storeId: storeB });
    expect(options.stores.some((store) => store.id === foreignStore)).toBe(false);
    expect((await request('PUT', '/auth/work-context', { mode: 'STORE', storeId: foreignStore })).status).toBe(403);

    const housing = await request('POST', '/housings/register', {
      communityId, businessType: 'WHOLE', trustType: 'SELF_OWNED',
      houseCode: `${tag}-登记`, doorNumber: '测试登记房门', defaultPricingAmount: '25.64',
    });
    expect(housing.status).toBe(201);
    expect(housing.body.data.storeId).toBe(storeB);

    const reserve = await request('POST', '/crm/reserve-housings', {
      businessType: 'WHOLE', plateType: 'PRIVATE', propertyAddress: '测试登记地址',
    });
    expect(reserve.status).toBe(201);
    expect(reserve.body.data.storeId).toBe(storeB);

    const billInput = {
      sourceType: 'MANUAL_ENTRY', tradeDirection: 'RECEIVABLE', counterpartyType: 'TENANT',
      counterpartyName: '测试记账人', tradeDate: '2032-01-01',
      items: [{ feeSubjectId, itemTradeDate: '2032-01-01', amount: '53.21' }],
    };
    const bill = await request('POST', '/finance/bills', { ...billInput, storeId: storeB });
    expect((await request('POST', '/finance/bills', billInput)).body.data.storeId).toBe(storeB);
    expect((await request('POST', '/finance/bills', { ...billInput, storeId: storeA })).status).toBe(403);
    expect(bill.status).toBe(201);
    expect(bill.body.data.storeId).toBe(storeB);
    expect((await request('POST', '/finance/bills', { ...billInput, storeId: foreignStore })).status).toBe(403);
    expect((await request('GET', `/crm/reserve-housings?storeId=${foreignStore}`)).status).toBe(403);
    expect(await prisma.withTenant(companyId, (tx) => tx.reserveHousing.count({ where: { storeId: foreignStore } }))).toBe(0);
    expect(await prisma.withTenant(otherCompanyId, (tx) => tx.reserveHousing.count({ where: { storeId: foreignStore } }))).toBe(1);
    await expect(prisma.withTenant(companyId, (tx) => tx.reserveHousing.create({
      data: { companyId: otherCompanyId, storeId: foreignStore, businessType: 'WHOLE', propertyAddress: '异公司测试地址' },
    }))).rejects.toThrow();

    const switchedCompany = await request('POST', '/auth/switch-company', { companyId: otherCompanyId });
    expect(switchedCompany.status).toBe(200);
    const otherProfile = await request('GET', '/auth/me', undefined, switchedCompany.body.data.accessToken);
    expect(otherProfile.body.data.workContext).toEqual({
      workScopeMode: 'STORE', currentWorkCityId: DEMO_IDS.cityShenzhen, currentWorkStoreId: DEMO_IDS.storeNanshan,
    });
  });
});

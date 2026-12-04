import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AUTH_CODES, buildDefaultPositionCorePermissions, normalizeCoreField3BizMatrix, syncLegacyFieldMaskingFromCore,
  type CoreBizType, type CoreField3BizMatrix,
} from '@mengine/contracts';
import type { Prisma } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { encryptPii, hashPassword, hmacBlindIndex, maskPhone } from '@mengine/domain-rules';
import { AppModule } from '../src/app.module';
import { DEFAULT_VISIBLE_RANGE } from '../src/common/auth.guards';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import type { TenantContext } from '../src/common/tenant.context';
import { FinanceService } from '../src/modules/finance/finance.service';
import { PropertyService } from '../src/modules/property/property.service';
import { RoomMediaService } from '../src/modules/property/room-media.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const businessTypes = ['WHOLE', 'JOINT', 'CENTRALIZED'] as const;

function grantOtherBusiness(businessType: CoreBizType) {
  const role = buildDefaultPositionCorePermissions(false);
  const other = businessType === 'JOINT' ? 'WHOLE' : 'JOINT';
  Object.assign(role[other].tenantFields, { paymentMethod: true, bonusDays: true });
  return role;
}

describe('房态列表字段权限（无库）', () => {
  function fixture(businessType: CoreBizType) {
    const company = normalizeCoreField3BizMatrix(null, 'ALL_TRUE');
    const role = grantOtherBusiness(businessType);
    const tenant: TenantContext = {
      companyId: '测试-勿用-公司', userId: '测试-勿用-用户', memberId: '测试-勿用-成员',
      storeId: '测试-勿用-门店', cityId: '测试-勿用-城市', groupId: null, positionId: '测试-勿用-职位',
      sessionId: '测试-勿用-会话', requestId: '测试-勿用-请求', displayName: '测试-勿用-员工', phoneMasked: '',
      visibleRangePolicy: DEFAULT_VISIBLE_RANGE, authCodes: [AUTH_CODES.LEASE_HOUSING_VIEW],
      dataRange: 'STORE', isSuperManager: false, fieldMaskingConfig: syncLegacyFieldMaskingFromCore(role, company),
    };
    const contract = {
      id: '测试-勿用-合同', businessType, creatorMemberId: '测试-勿用-其他成员', paymentMethodCode: 'quarterly', freeRentDays: 7,
    };
    const room = {
      id: '测试-勿用-房间', housingId: '测试-勿用-房源', storeId: tenant.storeId,
      // 房间所在业态有权，合同所在业态无权，用以区分两种判权来源。
      businessType: businessType === 'JOINT' ? 'WHOLE' : 'JOINT',
      activeContractId: contract.id, leaseState: 'LEASED', pricingAmount: '3000.00',
      housing: { community: {} }, store: {}, smartDevices: [],
    };
    const tx = {
      room: { findMany: () => [room], count: () => 1 },
      contractTreaty: {
        findMany: ({ where, select }: { where: Prisma.ContractTreatyWhereInput; select: Prisma.ContractTreatySelect }) => {
          if (!where.id) return [];
          return [Object.fromEntries(Object.entries(contract).filter(([key]) => select[key as keyof typeof contract]))];
        },
      },
      businessRuleConfig: { findFirst: () => ({ rulePayload: company }) },
      positionRole: { findFirst: () => ({ corePermissions: role }) },
      financeBill: { findMany: () => [] }, propertyVerifyRecord: { findMany: () => [] },
    };
    const prisma = { withTenant: (_id: string, run: (db: typeof tx) => unknown) => run(tx) } as unknown as TenantPrismaService;
    const service = new PropertyService(prisma, new RoomMediaService(prisma), new FinanceService(prisma));
    return { service, tenant, room, contract, role, company };
  }

  it.each(businessTypes)('%s 的活动合同没有字段授权时，房间仍在列表，两列均不返回原值', async (businessType) => {
    const { service, tenant, room, contract } = fixture(businessType);
    const { items } = await service.listRooms(tenant, {});
    expect(items).toMatchObject([{
      id: room.id, activeContractId: contract.id, _fieldPermissions: { viewGiveDays: true },
      activePaymentMethod: null, activeGiveDays: '***',
    }]);
  });

  it('职位开启本人豁免仍须公司允许；公司不保护字段时无需职位授权', async () => {
    const { service, tenant, contract, role, company } = fixture('WHOLE');
    contract.creatorMemberId = tenant.memberId;
    role.WHOLE.creatorSelfBypass = true;
    company.WHOLE.creatorSelfBypass = false;
    const page = () => service.listRooms(tenant, {});
    await expect(page()).resolves.toMatchObject({ items: [{ activePaymentMethod: null, activeGiveDays: '***' }] });
    company.WHOLE.creatorSelfBypass = true;
    await expect(page()).resolves.toMatchObject({ items: [{ activePaymentMethod: 'quarterly', activeGiveDays: 7 }] });
    role.WHOLE.creatorSelfBypass = false;
    Object.assign(company.WHOLE.tenantFields, { paymentMethod: false, bonusDays: false });
    await expect(page()).resolves.toMatchObject({ items: [{ activePaymentMethod: 'quarterly', activeGiveDays: 7 }] });
  });
});

/** PR4：整租 / 合租 / 集中列表 API 按业态与工作范围过滤 */
describe('QFT PR4 租赁列表按业态筛选', () => {
  let app: NestFastifyApplication;
  let adminToken = '';

  async function req(
    method: 'GET' | 'POST',
    url: string,
    opts?: { token?: string; body?: unknown },
  ) {
    const res = await app.inject({
      method,
      url,
      headers: {
        ...(opts?.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts?.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      payload: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const json = res.body ? JSON.parse(res.body) : null;
    return { status: res.statusCode, json };
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(
      AppModule,
      new FastifyAdapter({ logger: false }),
      { logger: false },
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.status).toBe(200);
    adminToken = login.json.data.tokens.accessToken;
  });

  afterAll(async () => {
    await app.close();
  });

  it.each([
    ['WHOLE', 'WHOLE'],
    ['JOINT', 'JOINT'],
    ['CENTRALIZED', 'CENTRALIZED'],
  ] as const)('GET /api/v1/rooms?businessType=%s 仅返回对应业态', async (queryType, rowType) => {
    const res = await req('GET', `/api/v1/rooms?businessType=${queryType}&pageSize=50`, { token: adminToken });
    expect(res.status).toBe(200);
    expect(Array.isArray(res.json.data)).toBe(true);
    if (rowType !== 'CENTRALIZED') {
      expect(res.json.data.length).toBeGreaterThan(0);
    }
    for (const row of res.json.data) {
      expect(row.businessType).toBe(rowType);
    }
  });

  it('GET /api/v1/rooms/statistics 支持 businessType 与列表口径一致', async () => {
    const list = await req('GET', '/api/v1/rooms?businessType=JOINT&pageSize=5', { token: adminToken });
    const stats = await req('GET', '/api/v1/rooms/statistics?businessType=JOINT', { token: adminToken });
    expect(list.status).toBe(200);
    expect(stats.status).toBe(200);
    expect(list.json.meta.pagination.total).toBe(stats.json.data.totalRooms);
  });

  describe('活动合同的缴费方式和赠送天数', () => {
    const companyId = DEMO_IDS.companyAlpha;
    const storeId = DEMO_IDS.storePudong;
    const prefix = `测试-勿用-280-${randomUUID().slice(0, 8)}`;
    const userId = randomUUID();
    const memberId = randomUUID();
    const positionId = randomUUID();
    const housingIds: string[] = [];
    const bypassCases = [
      ['合同录入人', 'creatorMemberId', 'creatorSelfBypass'],
      ['合同业务员', 'salesmanMemberId', 'salesmanSelfBypass'],
      ['合同管家', 'housekeeperMemberId', 'butlerSelfBypass'],
    ] as const;
    let prisma: TenantPrismaService;
    let staffToken: string;
    let company: CoreField3BizMatrix;
    let originalRule: { id: string; rulePayload: Prisma.InputJsonValue; updatedAt: Date } | undefined;

    beforeAll(async () => {
      prisma = app.get(TenantPrismaService);
      const password = randomUUID();
      const phone = `${prefix}-电话`;
      const phoneEncrypted = encryptPii(phone);
      const phoneHash = hmacBlindIndex(phone);
      const phoneMasked = maskPhone(phone);
      await prisma.runtime.userAccount.create({
        data: { id: userId, username: prefix, realName: prefix, passwordHash: hashPassword(password), phoneEncrypted, phoneHash, phoneMasked },
      });
      await prisma.withTenant(companyId, async (tx) => {
        const rule = await tx.businessRuleConfig.findFirstOrThrow({
          where: { scopeType: 'COMPANY', scopeId: companyId, ruleDomain: 'CRM_PROTECT', ruleKey: 'RBAC_CORE_FIELDS_CONFIG' },
        });
        originalRule = { id: rule.id, rulePayload: rule.rulePayload as Prisma.InputJsonValue, updatedAt: rule.updatedAt };
        company = normalizeCoreField3BizMatrix(rule.rulePayload, 'ALL_TRUE');
        for (const biz of businessTypes) {
          Object.assign(company[biz].tenantFields, { paymentMethod: true, bonusDays: true });
        }
        for (const [, , bypass] of bypassCases) company.WHOLE[bypass] = true;
        await tx.businessRuleConfig.update({ where: { id: rule.id }, data: { rulePayload: company as unknown as Prisma.InputJsonValue } });
        const authCode = AUTH_CODES.LEASE_HOUSING_VIEW;
        const permission = await tx.platformPermissionCatalog.findUniqueOrThrow({ where: { authCode } });
        await tx.positionRole.create({ data: { id: positionId, companyId, roleCode: prefix, roleName: prefix, dataRange: 'STORE' } });
        await tx.positionPermission.create({ data: { companyId, positionId, permissionId: permission.id, authCode } });
        await tx.companyMember.create({ data: { id: memberId, companyId, userId, storeId, positionId, userNumber: prefix, displayName: prefix } });

        for (const businessType of businessTypes) {
          const roles = businessType === 'WHOLE'
            ? ['房间管家', ...bypassCases.map(([name]) => name), '零天', '无合同']
            : ['房间管家'];
          for (const name of roles) {
            const houseCode = `${prefix}-${businessType}-${name}`;
            const housing = await tx.housing.create({
              data: { companyId, storeId, businessType, communityId: DEMO_IDS.communityAlpha1, houseCode, doorNumber: houseCode },
            });
            housingIds.push(housing.id);
            const room = await tx.room.create({
              data: {
                companyId, storeId, businessType, housingId: housing.id, houseCode, roomNumber: `测试-勿用-${name}`,
                pricingAmount: '3000.00', butlerMemberId: name === '房间管家' ? memberId : null,
                roomButlerMemberId: name === '房间管家' ? memberId : null,
              },
            });
            if (name === '无合同') continue;
            const owner = bypassCases.find(([roleName]) => roleName === name);
            const contract = await tx.contractTreaty.create({
              data: {
                companyId, storeId, businessType, housingId: housing.id, roomId: room.id, contractNo: houseCode,
                rentType: 'TENANT_RECEIVABLE', contractType: 'PAPER_ARCHIVE', signStatus: 'SIGNED', contractStatus: 'ACTIVE',
                propertyAddressSnapshot: houseCode, houseCodeSnapshot: houseCode, counterpartyNameSnapshot: `${prefix}-租客`,
                counterpartyPhoneEncrypted: phoneEncrypted, counterpartyPhoneHash: phoneHash, counterpartyPhoneMasked: phoneMasked,
                creatorMemberId: DEMO_IDS.memberAlphaAdmin, ...(owner ? { [owner[1]]: memberId } : {}),
                contractStart: new Date('2032-01-01'), contractEnd: new Date('2032-12-31'),
                rentPrice: '3000.00', depositMoney: '3000.00', paymentMethodCode: name === '零天' ? '3' : 'quarterly',
                freeRentDays: name === '零天' ? 0 : 7,
              },
            });
            await tx.room.update({ where: { id: room.id }, data: { activeContractId: contract.id, leaseState: 'LEASED' } });
          }
        }
      });
      const login = await req('POST', '/api/v1/auth/login', { body: { account: prefix, password, companyId } });
      expect(login.status).toBe(200);
      staffToken = login.json.data.tokens.accessToken;
    });

    afterAll(async () => {
      await prisma.withTenant(companyId, async (tx) => {
        if (originalRule) {
          const { id, ...data } = originalRule;
          await tx.businessRuleConfig.update({ where: { id }, data });
        }
        const where = { housingId: { in: housingIds } };
        await tx.room.updateMany({ where, data: { activeContractId: null } });
        await tx.contractTreaty.deleteMany({ where });
        await tx.room.deleteMany({ where });
        await tx.housing.deleteMany({ where: { id: { in: housingIds } } });
        await tx.companyMember.deleteMany({ where: { id: memberId } });
        await tx.positionRole.deleteMany({ where: { id: positionId } });
      });
      await prisma.runtime.userAccount.deleteMany({ where: { id: userId } });
    });

    async function setPosition(role: CoreField3BizMatrix, legacy = syncLegacyFieldMaskingFromCore(role, company)) {
      await prisma.withTenant(companyId, (tx) => tx.positionRole.update({
        where: { id: positionId }, data: { corePermissions: role as unknown as Prisma.InputJsonValue, fieldMaskingConfig: legacy },
      }));
    }

    async function readPage(businessType: CoreBizType, token = staffToken) {
      const query = new URLSearchParams({ businessType, searchField: 'houseCode', searchValue: prefix, pageSize: '50' });
      const res = await req('GET', `/api/v1/rooms?${query}`, { token });
      expect(res.status).toBe(200);
      return (name: string) => {
        const houseCode = `${prefix}-${businessType}-${name}`;
        const row = res.json.data.find((r: { houseCode: string }) => r.houseCode === houseCode);
        expect(row, houseCode).toBeDefined();
        return row;
      };
    }

    const hidden = { activePaymentMethod: null, activeGiveDays: '***' };
    const visible = { activePaymentMethod: 'quarterly', activeGiveDays: 7 };

    it.each(businessTypes)('%s：本业态无权、另一业态有权时，房间仍返回但两列不返回原值', async (biz) => {
      await setPosition(grantOtherBusiness(biz));
      const row = (await readPage(biz))('房间管家');
      expect(row).toMatchObject({ businessType: biz, _fieldPermissions: { viewGiveDays: true }, ...hidden });
      expect(JSON.stringify(row)).not.toMatch(/quarterly|(?:[:,]|\[)7(?=[,}\]])|"7"/);
    });

    it.each([
      ['paymentMethod', 'quarterly', '***'],
      ['bonusDays', null, 7],
    ] as const)('两列独立授权：只授予 %s', async (field, activePaymentMethod, activeGiveDays) => {
      const role = grantOtherBusiness('WHOLE');
      role.WHOLE.tenantFields[field] = true;
      await setPosition(role);
      expect((await readPage('WHOLE'))('房间管家')).toMatchObject({ activePaymentMethod, activeGiveDays });
    });

    it.each(bypassCases)('%s：豁免只认合同本人，关闭职位豁免后遮蔽', async (name, _field, bypass) => {
      const role = grantOtherBusiness('WHOLE');
      role.WHOLE[bypass] = true;
      await setPosition(role);
      const row = await readPage('WHOLE');
      expect(row(name)).toMatchObject(visible);
      expect(row('房间管家')).toMatchObject(hidden);
      role.WHOLE[bypass] = false;
      await setPosition(role);
      expect((await readPage('WHOLE'))(name)).toMatchObject(hidden);
    });

    it('汇总开关关闭时，即使本业态授予赠送天数仍须遮蔽', async () => {
      const role = buildDefaultPositionCorePermissions(true);
      await setPosition(role, { ...syncLegacyFieldMaskingFromCore(role, company), viewGiveDays: false });
      expect((await readPage('WHOLE'))('房间管家')).toMatchObject({
        _fieldPermissions: { viewGiveDays: false }, activePaymentMethod: 'quarterly', activeGiveDays: '***',
      });
    });

    it('无合同与合法零天保持原义，有合同但无权时零天也须遮蔽', async () => {
      await setPosition(grantOtherBusiness('WHOLE'));
      const row = await readPage('WHOLE');
      expect(row('无合同')).toMatchObject({ activeContractId: null, activePaymentMethod: null, activeGiveDays: 0 });
      expect(row('零天')).toMatchObject(hidden);
      const adminRow = await readPage('WHOLE', adminToken);
      expect(adminRow('房间管家')).toMatchObject(visible);
      await setPosition(buildDefaultPositionCorePermissions(true));
      const authorized = await readPage('WHOLE');
      expect(authorized('房间管家')).toMatchObject(visible);
      expect(authorized('零天')).toMatchObject({ activePaymentMethod: '3', activeGiveDays: 0 });
    });
  });
});

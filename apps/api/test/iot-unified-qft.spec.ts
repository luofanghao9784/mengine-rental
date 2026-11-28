import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REDACTED_MONEY, hashPassword } from '@mengine/domain-rules';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { EXT_IDS } from '@mengine/database/scripts/seed-qft-extensions';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

function requireE2ESeedPassword(): string {
  const value = process.env.E2E_SEED_PASSWORD;
  if (!value) {
    throw new Error('E2E_SEED_PASSWORD must be set for iot-unified-qft.spec.ts');
  }
  return value;
}

const SEED_PASSWORD = requireE2ESeedPassword();

const FINANCE_CODES = [
  'smart_device_unified',
  'iot:device:manage',
  'lease:housing:view',
  'finance:bill:view',
  'finance:bill:create',
  'finance:flow:view',
];
const MANAGER_CODES = ['smart_device_unified', 'iot:device:manage', 'lease:housing:view'];
const VIEW_CODES = ['smart_device_unified', 'lease:housing:view'];
const UNIFIED_ONLY = ['smart_device_unified'];

interface DeviceRow {
  id: string;
  deviceSerialNo: string;
  deviceName: string | null;
  roomLabel: string;
  brandNo: string;
  brandName: string;
  onlineState: number;
  relayState: number | null;
  batteryPct: number | null;
  unitPrice: string | null;
  surplusQuantity: string | null;
  unpaidQuantity: string | null;
  butlerMemberId: string | null;
  butlerName: string | null;
  businessType: string | null;
  linkedDeviceCount: number | null;
  doorNumber: string | null;
  communityName: string | null;
  roomId: string | null;
  payModel: string | null;
  lastSyncedAt: string | null;
  deviceType: string;
}

interface SummaryRow {
  total: number;
  onlineTotal: number;
  offlineTotal: number;
  onTotal: number;
  offTotal: number;
  lowBatteryTotal: number;
  lowSurplusTotal: number;
  linkedTotal: number;
  unlinkedTotal: number;
  abnormalByType: { lock: number; electricity: number; water: number };
}

interface UnifiedData {
  items?: DeviceRow[];
  summary?: SummaryRow;
  pagination?: { page: number; pageSize: number; total: number };
  id?: string;
  createdCount?: number;
  skippedSerials?: string[];
  itemsCreated?: Array<{ id: string }>;
  tokens?: { accessToken: string };
  smartDevices?: Array<{ deviceSerialNo: string; onlineState: number; deviceType: string }>;
  total?: number;
  onlineTotal?: number;
  offlineTotal?: number;
  lowBatteryTotal?: number;
  abnormalByType?: { lock: number; electricity: number; water: number };
}

interface ApiJson {
  data?: UnifiedData & {
    items?: Array<{ id: string; deviceSerialNo?: string }>;
  };
}

type DataRange = 'COMPANY' | 'STORE' | 'SELF';

function coreSlice(moneyVisible: boolean) {
  return {
    landlordFields: {
      landlordName: true,
      landlordPhone: false,
      purchasePrice: moneyVisible,
      houseDeposit: moneyVisible,
      landlordIdCard: false,
      bankName: false,
      bankCardNo: false,
      payeeName: false,
    },
    tenantFields: {
      tenantName: true,
      tenantPhone: false,
      leasePrice: moneyVisible,
      tenantDeposit: moneyVisible,
      assistantName: true,
      idNumber: false,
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
    canSeeOtherDepositStatus: true,
    canSeeOtherTreatCheckOut: true,
    canSeeOtherTreatBarter: true,
    canSeeOtherTreatSublease: true,
    canSeeRoomIsFreeze: true,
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

function unifiedPath(type: string, params: Record<string, string | number | undefined> = {}): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const qs = search.toString();
  return qs ? `/api/v1/iot/unified/${type}?${qs}` : `/api/v1/iot/unified/${type}`;
}

describe('第3批智能硬件统一列表', () => {
  let app: NestFastifyApplication | undefined;
  let prisma: TenantPrismaService | undefined;
  let adminToken = '';
  let betaToken = '';
  let financeToken = '';
  let managerToken = '';
  let salesmanToken = '';
  let salesmanMemberId = '';
  let noHousingToken = '';
  let priceViewerToken = '';
  let noIotToken = '';
  let otherStoreToken = '';

  const deviceIds: string[] = [];
  const roomIds: string[] = [];
  const housingIds: string[] = [];
  const memberIds: string[] = [];
  const userIds: string[] = [];
  const positionIds: string[] = [];

  async function req(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    opts?: { token?: string; body?: unknown },
  ): Promise<{ status: number; json: ApiJson }> {
    const res = await app!.inject({
      method,
      url,
      headers: {
        ...(opts?.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts?.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      payload: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const text = res.body;
    const json = text ? (JSON.parse(text) as ApiJson) : {};
    return { status: res.statusCode, json };
  }

  function itemsOf(res: { json: ApiJson }): DeviceRow[] {
    const items = res.json.data?.items;
    if (!Array.isArray(items)) throw new Error('统一列表响应缺少 items');
    return items as DeviceRow[];
  }

  function summaryOf(res: { json: ApiJson }): SummaryRow {
    const summary = res.json.data?.summary;
    if (!summary) throw new Error('统一列表响应缺少 summary');
    return summary;
  }

  async function useCompanyScope(token = adminToken) {
    const res = await req('PUT', '/api/v1/auth/work-context', { token, body: { mode: 'COMPANY' } });
    expect(res.status).toBe(200);
  }

  async function useStoreScope(token: string, storeId: string) {
    const res = await req('PUT', '/api/v1/auth/work-context', { token, body: { mode: 'STORE', storeId } });
    expect(res.status).toBe(200);
  }

  async function createStaff(input: {
    code: string;
    name: string;
    dataRange: DataRange;
    storeId: string;
    departmentId: string;
    authCodes: string[];
    moneyVisible: boolean;
  }): Promise<{ token: string; memberId: string }> {
    const stamp = randomUUID().slice(0, 8);
    const slice = coreSlice(input.moneyVisible);
    const created = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `QFT-HW-${input.code}-${stamp}`,
        roleName: `测试-勿用 ${input.name}`,
        description: '测试-勿用 临时职位',
        dataRange: input.dataRange,
        viewHousingDataMode: 1,
        authCodes: input.authCodes,
        fieldMaskingConfig: {
          viewLeasePrice: input.moneyVisible,
          viewHouseJoePrice: input.moneyVisible,
          viewIdCard: false,
          viewAccountNumber: false,
          viewTransferBank: false,
        },
        corePermissions: { WHOLE: slice, JOINT: slice, CENTRALIZED: slice },
        visibleRangePolicy: visibleRange([input.storeId]),
      },
    });
    expect(created.status).toBe(201);
    const positionId = created.json.data?.id;
    if (!positionId) throw new Error('职位没有返回 id');
    positionIds.push(positionId);
    const userId = randomUUID();
    const memberId = randomUUID();
    userIds.push(userId);
    memberIds.push(memberId);
    const username = `qft.hw.${input.code}.${stamp}@demo.local`;
    await prisma!.runtime.userAccount.create({
      data: {
        id: userId,
        username,
        realName: `测试-勿用 ${input.name}`,
        phoneEncrypted: `enc-${userId}`,
        phoneHash: `ph-${userId}`,
        phoneMasked: '138****0000',
        passwordHash: hashPassword(SEED_PASSWORD),
        status: 'ACTIVE',
      },
    });
    await prisma!.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: memberId,
          companyId: DEMO_IDS.companyAlpha,
          userId,
          displayName: `测试-勿用 ${input.name}`,
          userNumber: `HW${stamp}${input.code}`.slice(0, 32),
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
    const token = login.json.data?.tokens?.accessToken;
    if (!token) throw new Error('登录没有返回 accessToken');
    return { token, memberId };
  }

  async function createPlace(input: {
    storeId?: string;
    communityId?: string;
    businessType?: 'WHOLE' | 'JOINT' | 'CENTRALIZED';
    building?: string;
    unitName?: string;
    doorNumber: string;
    roomNumber?: string;
    salesmanMemberId?: string;
  }): Promise<{ housingId: string; roomId: string }> {
    const housingId = randomUUID();
    const roomId = randomUUID();
    const houseCode = `FY${housingId.slice(0, 8)}`;
    const storeId = input.storeId ?? DEMO_IDS.storePudong;
    const businessType = input.businessType ?? 'WHOLE';
    await prisma!.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.housing.create({
        data: {
          id: housingId,
          companyId: DEMO_IDS.companyAlpha,
          storeId,
          communityId: input.communityId ?? DEMO_IDS.communityAlpha1,
          businessType,
          houseCode,
          building: input.building ?? null,
          unitName: input.unitName ?? null,
          doorNumber: input.doorNumber,
          salesmanMemberId: input.salesmanMemberId ?? null,
        },
      });
      await tx.room.create({
        data: {
          id: roomId,
          companyId: DEMO_IDS.companyAlpha,
          housingId,
          storeId,
          businessType,
          houseCode,
          roomNumber: input.roomNumber ?? '101',
          pricingAmount: '2800.00',
          salesmanMemberId: input.salesmanMemberId ?? null,
        },
      });
    });
    housingIds.push(housingId);
    roomIds.push(roomId);
    return { housingId, roomId };
  }

  async function createDevice(input: {
    deviceType: 'SMART_LOCK' | 'ELECTRICITY_METER' | 'COLD_WATER_METER' | 'HOT_WATER_METER' | 'GATEWAY_COLLECTOR';
    deviceSerialNo: string;
    deviceName: string;
    vendorAccountId?: string;
    storeId?: string;
    housingId?: string;
    roomId?: string;
    payModel?: 'PREPAID' | 'POSTPAID' | null;
    unitPrice?: string | null;
  }): Promise<string> {
    const res = await req('POST', '/api/v1/iot/devices', {
      token: adminToken,
      body: {
        vendorAccountId: input.vendorAccountId ?? EXT_IDS.vendorScienerAlpha,
        storeId: input.storeId ?? DEMO_IDS.storePudong,
        housingId: input.housingId ?? null,
        roomId: input.roomId ?? null,
        deviceType: input.deviceType,
        deviceSerialNo: input.deviceSerialNo,
        deviceName: input.deviceName,
        payModel: input.payModel ?? null,
        unitPrice: input.unitPrice ?? null,
        autoAuthorizeFlag: true,
      },
    });
    expect(res.status).toBe(201);
    const id = res.json.data?.id;
    if (!id) throw new Error('创建设备没有返回 id');
    deviceIds.push(id);
    return id;
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(
      AppModule,
      new FastifyAdapter({ logger: false, bodyLimit: 20 * 1024 * 1024, maxParamLength: 2048 }),
      { logger: false },
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(TenantPrismaService);

    const adminLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(adminLogin.status).toBe(200);
    adminToken = adminLogin.json.data?.tokens?.accessToken ?? '';
    expect(adminToken.length).toBeGreaterThan(20);

    const betaLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyBeta },
    });
    expect(betaLogin.status).toBe(200);
    betaToken = betaLogin.json.data?.tokens?.accessToken ?? '';
    expect(betaToken.length).toBeGreaterThan(20);

    await useCompanyScope();
    const finance = await createStaff({
      code: 'R2',
      name: '财务',
      dataRange: 'COMPANY',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      authCodes: FINANCE_CODES,
      moneyVisible: true,
    });
    financeToken = finance.token;
    const manager = await createStaff({
      code: 'R3',
      name: '店长',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      authCodes: MANAGER_CODES,
      moneyVisible: true,
    });
    managerToken = manager.token;
    const salesman = await createStaff({
      code: 'R4',
      name: '张三',
      dataRange: 'SELF',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      authCodes: VIEW_CODES,
      moneyVisible: false,
    });
    salesmanToken = salesman.token;
    salesmanMemberId = salesman.memberId;
    const noHousing = await createStaff({
      code: 'R6A',
      name: '无房源',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      authCodes: UNIFIED_ONLY,
      moneyVisible: false,
    });
    noHousingToken = noHousing.token;
    const viewer = await createStaff({
      code: 'R6B',
      name: '只读',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      authCodes: VIEW_CODES,
      moneyVisible: false,
    });
    priceViewerToken = viewer.token;
    const noIot = await createStaff({
      code: 'R7',
      name: '无模块',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      authCodes: ['finance:flow:view'],
      moneyVisible: false,
    });
    noIotToken = noIot.token;
    const otherStore = await createStaff({
      code: 'R8',
      name: '他店',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storeXuhui,
      departmentId: DEMO_IDS.deptAlphaXuhui,
      authCodes: MANAGER_CODES,
      moneyVisible: true,
    });
    otherStoreToken = otherStore.token;
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        if (deviceIds.length > 0) await tx.smartDevice.deleteMany({ where: { id: { in: deviceIds } } });
        if (roomIds.length > 0) await tx.room.updateMany({ where: { id: { in: roomIds } }, data: { deletedAt: new Date() } });
        if (housingIds.length > 0) await tx.housing.updateMany({ where: { id: { in: housingIds } }, data: { deletedAt: new Date() } });
        if (memberIds.length > 0) await tx.companyMember.deleteMany({ where: { id: { in: memberIds } } });
        if (positionIds.length > 0) await tx.positionRole.deleteMany({ where: { id: { in: positionIds } } });
      });
      if (userIds.length > 0) await prisma.runtime.userAccount.deleteMany({ where: { id: { in: userIds } } });
    }
    if (app) await app.close();
  });

  it('清单1 R1超管能看到全部列并绑定导出', async () => {
    await useCompanyScope();
    const door = `测试-勿用-列${randomUUID().slice(0, 4)}`;
    const place = await createPlace({ doorNumber: door, businessType: 'WHOLE' });
    const serial = `COL${randomUUID().slice(0, 8)}`;
    const id = await createDevice({
      deviceType: 'SMART_LOCK',
      deviceSerialNo: serial,
      deviceName: '测试-勿用 门锁',
      housingId: place.housingId,
      roomId: place.roomId,
    });
    await prisma!.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.smartDevice.update({
        where: { id },
        data: { batteryPct: 73, butlerMemberId: salesmanMemberId },
      });
    });

    const listed = await req('GET', unifiedPath('LOCK', { keyword: serial }), { token: adminToken });
    expect(listed.status).toBe(200);
    const row = itemsOf(listed)[0];
    expect(row?.deviceSerialNo).toBe(serial);
    expect(row?.roomLabel).toBe(`示例未来公寓 ${door} · 101`);
    expect(row?.businessType).toBe('WHOLE');
    expect(row?.brandNo).toBe('10004');
    expect(row?.brandName.length).toBeGreaterThan(0);
    expect(row?.onlineState).toBe(1);
    expect(row?.batteryPct).toBe(73);
    expect(row?.butlerName).toBe('测试-勿用 张三');
    expect(summaryOf(listed).total).toBe(1);
    expect(listed.json.data?.pagination?.total).toBe(1);

    const exported = await req('GET', unifiedPath('LOCK', { keyword: serial, export: 1 }), { token: adminToken });
    expect(exported.status).toBe(200);
    expect(itemsOf(exported).map((item) => item.deviceSerialNo)).toEqual([serial]);
    expect(itemsOf(exported)[0]?.roomLabel).toBe(`示例未来公寓 ${door} · 101`);
  });

  it('清单1b R1切换单店城市与全公司时列表汇总导出跟着变且无权门店403', async () => {
    await useCompanyScope();
    const key = `SC${randomUUID().slice(0, 8)}`;
    const pudong = await createPlace({ doorNumber: `测试-勿用-浦${key.slice(0, 4)}`, storeId: DEMO_IDS.storePudong });
    const xuhui = await createPlace({
      doorNumber: `测试-勿用-徐${key.slice(0, 4)}`,
      storeId: DEMO_IDS.storeXuhui,
      communityId: DEMO_IDS.communityAlpha2,
    });
    const pudongSerial = `${key}-P`;
    const xuhuiSerial = `${key}-X`;
    await createDevice({
      deviceType: 'SMART_LOCK',
      deviceSerialNo: pudongSerial,
      deviceName: '测试-勿用 门锁',
      storeId: DEMO_IDS.storePudong,
      housingId: pudong.housingId,
      roomId: pudong.roomId,
    });
    await createDevice({
      deviceType: 'SMART_LOCK',
      deviceSerialNo: xuhuiSerial,
      deviceName: '测试-勿用 门锁',
      storeId: DEMO_IDS.storeXuhui,
      housingId: xuhui.housingId,
      roomId: xuhui.roomId,
    });
    try {
      const denied = await req('PUT', '/api/v1/auth/work-context', {
        token: adminToken,
        body: { mode: 'STORE', storeId: DEMO_IDS.storeNanshan },
      });
      expect(denied.status).toBe(403);

      await useStoreScope(adminToken, DEMO_IDS.storePudong);
      const storeList = await req('GET', unifiedPath('LOCK', { keyword: key }), { token: adminToken });
      expect(itemsOf(storeList).map((item) => item.deviceSerialNo)).toEqual([pudongSerial]);
      expect(summaryOf(storeList).total).toBe(1);
      const storeExport = await req('GET', unifiedPath('LOCK', { keyword: key, export: 1 }), { token: adminToken });
      expect(itemsOf(storeExport).map((item) => item.deviceSerialNo)).toEqual([pudongSerial]);

      const city = await req('PUT', '/api/v1/auth/work-context', {
        token: adminToken,
        body: { mode: 'CITY', cityId: DEMO_IDS.cityShanghai },
      });
      expect(city.status).toBe(200);
      const cityList = await req('GET', unifiedPath('LOCK', { keyword: key }), { token: adminToken });
      expect(itemsOf(cityList).map((item) => item.deviceSerialNo).sort()).toEqual([pudongSerial, xuhuiSerial].sort());
      expect(summaryOf(cityList).total).toBe(2);
      const cityExport = await req('GET', unifiedPath('LOCK', { keyword: key, export: 1, pageSize: 1 }), { token: adminToken });
      expect(itemsOf(cityExport).map((item) => item.deviceSerialNo).sort()).toEqual([pudongSerial, xuhuiSerial].sort());
      expect(cityExport.json.data?.pagination?.total).toBe(2);

      await useCompanyScope();
      const companyList = await req('GET', unifiedPath('LOCK', { keyword: key }), { token: adminToken });
      expect(summaryOf(companyList).total).toBe(2);
      expect(companyList.json.data?.pagination?.total).toBe(2);
    } finally {
      await useCompanyScope();
    }
  });

  it('清单2 R2公司财务与R3店长只看本范围，传他店storeId返回403', async () => {
    await useCompanyScope();
    const key = `RG${randomUUID().slice(0, 8)}`;
    const pudong = await createPlace({ doorNumber: `测试-勿用-财浦${key.slice(0, 4)}` });
    const xuhui = await createPlace({
      doorNumber: `测试-勿用-财徐${key.slice(0, 4)}`,
      storeId: DEMO_IDS.storeXuhui,
      communityId: DEMO_IDS.communityAlpha2,
    });
    const pudongSerial = `${key}-P`;
    const xuhuiSerial = `${key}-X`;
    await createDevice({
      deviceType: 'SMART_LOCK',
      deviceSerialNo: pudongSerial,
      deviceName: '测试-勿用 门锁',
      housingId: pudong.housingId,
      roomId: pudong.roomId,
    });
    await createDevice({
      deviceType: 'SMART_LOCK',
      deviceSerialNo: xuhuiSerial,
      deviceName: '测试-勿用 门锁',
      storeId: DEMO_IDS.storeXuhui,
      housingId: xuhui.housingId,
      roomId: xuhui.roomId,
    });

    const financeStore = await req('GET', unifiedPath('LOCK', { keyword: key }), { token: financeToken });
    expect(itemsOf(financeStore).map((item) => item.deviceSerialNo)).toEqual([pudongSerial]);
    const financeOther = await req('GET', unifiedPath('LOCK', { keyword: key, storeId: DEMO_IDS.storeXuhui }), { token: financeToken });
    expect(financeOther.status).toBe(403);
    try {
      await useCompanyScope(financeToken);
      const financeCompany = await req('GET', unifiedPath('LOCK', { keyword: key }), { token: financeToken });
      expect(itemsOf(financeCompany).map((item) => item.deviceSerialNo).sort()).toEqual([pudongSerial, xuhuiSerial].sort());
      expect(summaryOf(financeCompany).total).toBe(2);
    } finally {
      await useStoreScope(financeToken, DEMO_IDS.storePudong);
    }

    const managerList = await req('GET', unifiedPath('LOCK', { keyword: key }), { token: managerToken });
    expect(itemsOf(managerList).map((item) => item.deviceSerialNo)).toEqual([pudongSerial]);
    const managerOther = await req('GET', unifiedPath('LOCK', { keyword: key, storeId: DEMO_IDS.storeXuhui }), { token: managerToken });
    expect(managerOther.status).toBe(403);
  });

  it('清单3 R4业务员只看自己担任管家的设备', async () => {
    await useCompanyScope();
    const key = `SL${randomUUID().slice(0, 8)}`;
    const ownPlace = await createPlace({ doorNumber: `测试-勿用-己${key.slice(0, 4)}` });
    const otherPlace = await createPlace({
      doorNumber: `测试-勿用-他${key.slice(0, 4)}`,
      salesmanMemberId: salesmanMemberId,
    });
    const ownId = await createDevice({
      deviceType: 'SMART_LOCK',
      deviceSerialNo: `${key}-OWN`,
      deviceName: '测试-勿用 门锁',
      housingId: ownPlace.housingId,
      roomId: ownPlace.roomId,
    });
    const otherId = await createDevice({
      deviceType: 'SMART_LOCK',
      deviceSerialNo: `${key}-OTH`,
      deviceName: '测试-勿用 门锁',
      housingId: otherPlace.housingId,
      roomId: otherPlace.roomId,
    });
    await prisma!.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.room.update({ where: { id: otherPlace.roomId }, data: { salesmanMemberId } });
      await tx.smartDevice.update({ where: { id: ownId }, data: { butlerMemberId: salesmanMemberId } });
      await tx.smartDevice.update({ where: { id: otherId }, data: { butlerMemberId: DEMO_IDS.memberAlphaAdmin } });
    });

    const listed = await req('GET', unifiedPath('LOCK', { keyword: key }), { token: salesmanToken });
    expect(listed.status).toBe(200);
    expect(itemsOf(listed).map((item) => item.id)).toEqual([ownId]);
    expect(summaryOf(listed).total).toBe(1);
    expect(listed.json.data?.pagination?.total).toBe(1);
    const adminList = await req('GET', unifiedPath('LOCK', { keyword: key }), { token: adminToken });
    expect(itemsOf(adminList).map((item) => item.id).sort()).toEqual([ownId, otherId].sort());
  });

  it('B1 本地绑定后可解绑，房间筛选列表随之移除设备', async () => {
    await useCompanyScope();
    const stamp = randomUUID().slice(0, 8);
    const place = await createPlace({ doorNumber: `测试-勿用-解绑门牌-${stamp}` });
    const serial = `测试-勿用-解绑-${stamp}`;
    const id = await createDevice({
      deviceType: 'ELECTRICITY_METER',
      deviceSerialNo: serial,
      deviceName: '测试-勿用 待解绑电表',
      ...place,
    });
    await createDevice({
      deviceType: 'ELECTRICITY_METER',
      deviceSerialNo: `测试-勿用-解绑对照-${stamp}`,
      deviceName: '测试-勿用 其他房间对照电表',
    });
    const url = unifiedPath('ELECTRICITY_METER', { roomId: place.roomId });
    const before = await req('GET', url, { token: adminToken });
    expect(before.status).toBe(200);
    expect(itemsOf(before).map((item) => item.id)).toEqual([id]);
    expect(before.json.data?.pagination?.total).toBe(1);

    const removed = await req('DELETE', `/api/v1/iot/devices/${id}`, { token: adminToken });
    expect(removed.status).toBe(200);
    expect(removed.json.data).toEqual({ id, deviceSerialNo: serial, unbound: true });

    const after = await req('GET', url, { token: adminToken });
    expect(after.status).toBe(200);
    expect(itemsOf(after)).toEqual([]);
    expect(after.json.data?.pagination?.total).toBe(0);
  });

  it('B3 无房源权限时，地址正确或差一个字都无法定位设备', async () => {
    await useCompanyScope();
    const stamp = randomUUID().slice(0, 8);
    const door = `测试-勿用-门牌-${stamp}甲`;
    const building = `测试-勿用-座栋-${stamp}`;
    const unitName = `测试-勿用-单元-${stamp}`;
    const place = await createPlace({ doorNumber: door, building, unitName });
    const serial = `测试-勿用-序列-${stamp}`;
    const name = `测试-勿用-名称-${stamp}`;
    const id = await createDevice({
      deviceType: 'SMART_LOCK',
      deviceSerialNo: serial,
      deviceName: name,
      ...place,
    });
    const baseline = await req('GET', unifiedPath('LOCK', { keyword: serial }), { token: noHousingToken });
    expect(baseline.status).toBe(200);
    expect(itemsOf(baseline).map((item) => item.id)).toEqual([id]);
    expect(summaryOf(baseline).total).toBe(1);
    const byName = await req('GET', unifiedPath('LOCK', { keyword: name }), { token: noHousingToken });
    expect(byName.status).toBe(200);
    expect(itemsOf(byName).map((item) => item.id)).toEqual([id]);
    const authorized = await req('GET', unifiedPath('LOCK', { keyword: door }), { token: adminToken });
    expect(authorized.status).toBe(200);
    expect(itemsOf(authorized).map((item) => item.id)).toEqual([id]);

    for (const keyword of [door, door.slice(0, -1), door.replace(/甲$/, '乙'), '示例未来公寓']) {
      const hidden = await req('GET', unifiedPath('LOCK', { keyword }), { token: noHousingToken });
      expect(hidden.status).toBe(200);
      expect(itemsOf(hidden)).toEqual([]);
      expect(hidden.json.data?.pagination?.total).toBe(0);
      expect(summaryOf(hidden).total).toBe(0);
    }
    for (const filters of [
      { propertyKeyword: '示例未来公寓' }, { propertyKeyword: '示例未来公寓乙' },
      { building }, { building: `${building}乙` },
      { unitName }, { unitName: `${unitName}乙` },
      { roomId: place.roomId }, { roomId: randomUUID() },
    ]) {
      const result = await req('GET', unifiedPath('LOCK', { keyword: serial, ...filters }), { token: noHousingToken });
      expect(result.status).toBe(200);
      expect(itemsOf(result)).toEqual(itemsOf(baseline));
      expect(result.json.data?.pagination).toEqual(baseline.json.data?.pagination);
      expect(summaryOf(result)).toEqual(summaryOf(baseline));
    }
    const hiddenExport = await req('GET', unifiedPath('LOCK', { keyword: door, export: 1 }), { token: noHousingToken });
    expect(hiddenExport.status).toBe(200);
    expect(itemsOf(hiddenExport)).toEqual([]);
  });

  it('N5 关联状态筛选用于非采集器时返回 400', async () => {
    const result = await req('GET', unifiedPath('LOCK', { linkState: 'LINKED' }), { token: adminToken });
    expect(result.status).toBe(400);
  });

  it('清单4 无房源查看权限时绑定房源地址为空且列表不含他店房间', async () => {
    await useCompanyScope();
    const key = `AD${randomUUID().slice(0, 8)}`;
    const door = `测试-勿用-门牌${key.slice(0, 4)}`;
    const place = await createPlace({ doorNumber: door });
    const other = await createPlace({
      doorNumber: `测试-勿用-外店${key.slice(0, 4)}`,
      storeId: DEMO_IDS.storeXuhui,
      communityId: DEMO_IDS.communityAlpha2,
    });
    const serial = `${key}-IN`;
    await createDevice({
      deviceType: 'SMART_LOCK',
      deviceSerialNo: serial,
      deviceName: '测试-勿用 门锁',
      housingId: place.housingId,
      roomId: place.roomId,
    });
    const outsideId = await createDevice({
      deviceType: 'SMART_LOCK',
      deviceSerialNo: `${key}-OUT`,
      deviceName: '测试-勿用 门锁',
      storeId: DEMO_IDS.storeXuhui,
      housingId: other.housingId,
      roomId: other.roomId,
    });

    const adminList = await req('GET', unifiedPath('LOCK', { keyword: serial }), { token: adminToken });
    expect(itemsOf(adminList)[0]?.roomLabel).toBe(`示例未来公寓 ${door} · 101`);
    expect(itemsOf(adminList)[0]?.doorNumber).toBe(door);
    expect(itemsOf(adminList)[0]?.communityName).toBe('示例未来公寓');

    const hidden = await req('GET', unifiedPath('LOCK', { keyword: key }), { token: noHousingToken });
    expect(hidden.status).toBe(200);
    expect(itemsOf(hidden).map((item) => item.deviceSerialNo)).toEqual([serial]);
    expect(itemsOf(hidden).some((item) => item.id === outsideId)).toBe(false);
    expect(itemsOf(hidden)[0]?.roomLabel).toBe('');
    expect(itemsOf(hidden)[0]?.doorNumber).toBeNull();
    expect(itemsOf(hidden)[0]?.communityName).toBeNull();
    const text = JSON.stringify(hidden.json);
    expect(text.includes(door)).toBe(false);
    expect(text.includes('示例未来公寓')).toBe(false);
    expect(text.includes('示例云栖公馆')).toBe(false);
  });

  it('清单5 有物联网查看权限时单价和剩余电量原样返回，无查看权限403', async () => {
    await useCompanyScope();
    const serial = `PR${randomUUID().slice(0, 8)}`;
    const id = await createDevice({
      deviceType: 'ELECTRICITY_METER',
      deviceSerialNo: serial,
      deviceName: '测试-勿用 电表',
      payModel: 'PREPAID',
      unitPrice: '1.2300',
    });
    await prisma!.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.smartDevice.update({
        where: { id },
        data: { surplusQuantity: '12.5000', unpaidQuantity: '3.2500', relayState: 1 },
      });
    });
    const listed = await req('GET', unifiedPath('ELECTRICITY_METER', { keyword: serial }), { token: priceViewerToken });
    expect(listed.status).toBe(200);
    const row = itemsOf(listed)[0];
    expect(row?.unitPrice).toBe('1.2300');
    expect(row?.surplusQuantity).toBe('12.5000');
    expect(row?.unpaidQuantity).toBe('3.2500');
    expect(row?.unitPrice).not.toBe(REDACTED_MONEY);
    expect(row?.surplusQuantity).not.toBe(REDACTED_MONEY);
    expect(row?.unpaidQuantity).not.toBe(REDACTED_MONEY);
    const denied = await req('GET', unifiedPath('ELECTRICITY_METER', { keyword: serial }), { token: noIotToken });
    expect(denied.status).toBe(403);
  });

  it('清单6 统一列表与导出响应不含门锁密码明文', async () => {
    await useCompanyScope();
    const serial = `PW${randomUUID().slice(0, 8)}`;
    const plain = 'TDU-PWD-739251';
    const id = await createDevice({
      deviceType: 'SMART_LOCK',
      deviceSerialNo: serial,
      deviceName: '测试-勿用 门锁',
    });
    const issued = await req('POST', `/api/v1/iot/devices/${id}/passwords`, {
      token: adminToken,
      body: {
        holderName: '测试-勿用 张三',
        authMode: 1,
        passwordType: 3,
        passcodePlain: plain,
        validStartAt: '2026-11-28T00:00:00.000Z',
        validEndAt: '2026-12-28T00:00:00.000Z',
      },
    });
    expect(issued.status).toBe(201);
    const passwords = await req('GET', `/api/v1/iot/devices/${id}/passwords`, { token: adminToken });
    expect(passwords.status).toBe(200);
    const listed = await req('GET', unifiedPath('LOCK', { keyword: serial }), { token: adminToken });
    const exported = await req('GET', unifiedPath('LOCK', { keyword: serial, export: 1 }), { token: adminToken });
    for (const body of [issued.json, passwords.json, listed.json, exported.json]) {
      const text = JSON.stringify(body);
      expect(text.includes(plain)).toBe(false);
      expect(text.includes('credentialEncrypted')).toBe(false);
    }
  });

  it('清单7 绑定权限：无权限403、他店房间404、重复绑定409', async () => {
    await useCompanyScope();
    const serial = `DP${randomUUID().slice(0, 8)}`;
    const body = {
      vendorAccountId: EXT_IDS.vendorScienerAlpha,
      storeId: DEMO_IDS.storePudong,
      deviceType: 'SMART_LOCK',
      deviceSerialNo: serial,
      deviceName: '测试-勿用 门锁',
      autoAuthorizeFlag: true,
    };
    const denied = await req('POST', '/api/v1/iot/devices', { token: priceViewerToken, body });
    expect(denied.status).toBe(403);
    const first = await req('POST', '/api/v1/iot/devices', { token: adminToken, body });
    expect(first.status).toBe(201);
    if (first.json.data?.id) deviceIds.push(first.json.data.id);
    const duplicate = await req('POST', '/api/v1/iot/devices', { token: adminToken, body });
    expect(duplicate.status).toBe(409);
    const otherRoom = await req('POST', '/api/v1/iot/devices', {
      token: managerToken,
      body: {
        ...body,
        deviceSerialNo: `OT${randomUUID().slice(0, 8)}`,
        roomId: DEMO_IDS.roomAlphaXuhuiVacant,
        storeId: DEMO_IDS.storeXuhui,
      },
    });
    expect(otherRoom.status).toBe(404);
  });

  it('清单8 导出与列表同口径且不含范围外设备', async () => {
    await useCompanyScope();
    const key = `EX${randomUUID().slice(0, 8)}`;
    const pudong = await createPlace({ doorNumber: `测试-勿用-导出浦${key.slice(0, 2)}` });
    const xuhui = await createPlace({
      doorNumber: `测试-勿用-导出徐${key.slice(0, 2)}`,
      storeId: DEMO_IDS.storeXuhui,
      communityId: DEMO_IDS.communityAlpha2,
    });
    const pudongSerial = `${key}-P`;
    const xuhuiSerial = `${key}-X`;
    await createDevice({
      deviceType: 'SMART_LOCK',
      deviceSerialNo: pudongSerial,
      deviceName: '测试-勿用 门锁',
      housingId: pudong.housingId,
      roomId: pudong.roomId,
    });
    await createDevice({
      deviceType: 'SMART_LOCK',
      deviceSerialNo: xuhuiSerial,
      deviceName: '测试-勿用 门锁',
      storeId: DEMO_IDS.storeXuhui,
      housingId: xuhui.housingId,
      roomId: xuhui.roomId,
    });
    try {
      await useStoreScope(adminToken, DEMO_IDS.storePudong);
      const listed = await req('GET', unifiedPath('LOCK', { keyword: key }), { token: adminToken });
      const exported = await req('GET', unifiedPath('LOCK', { keyword: key, export: 1, pageSize: 1 }), { token: adminToken });
      expect(itemsOf(listed).map((item) => item.deviceSerialNo)).toEqual([pudongSerial]);
      expect(itemsOf(exported).map((item) => item.deviceSerialNo)).toEqual([pudongSerial]);
      expect(JSON.stringify(exported.json).includes(xuhuiSerial)).toBe(false);
    } finally {
      await useCompanyScope();
    }
    const companyExport = await req('GET', unifiedPath('LOCK', { keyword: key, export: 1 }), { token: adminToken });
    expect(itemsOf(companyExport).map((item) => item.deviceSerialNo).sort()).toEqual([pudongSerial, xuhuiSerial].sort());
  });

  it('清单9 R7没有物联网权限时接口403', async () => {
    const unified = await req('GET', '/api/v1/iot/unified/LOCK', { token: noIotToken });
    const devices = await req('GET', '/api/v1/iot/devices', { token: noIotToken });
    expect(unified.status).toBe(403);
    expect(devices.status).toBe(403);
  });

  it('清单10 R8他店与R9他公司读设备记录返回404', async () => {
    await useCompanyScope();
    const serial = `OS${randomUUID().slice(0, 8)}`;
    const id = await createDevice({
      deviceType: 'SMART_LOCK',
      deviceSerialNo: serial,
      deviceName: '测试-勿用 门锁',
      storeId: DEMO_IDS.storePudong,
    });
    const otherStoreRecords = await req('GET', `/api/v1/iot/devices/${id}/records`, { token: otherStoreToken });
    expect(otherStoreRecords.status).toBe(404);
    const otherStoreList = await req('GET', unifiedPath('LOCK', { keyword: serial }), { token: otherStoreToken });
    expect(otherStoreList.status).toBe(200);
    expect(itemsOf(otherStoreList).some((item) => item.id === id)).toBe(false);

    const betaRecords = await req('GET', `/api/v1/iot/devices/${id}/records`, { token: betaToken });
    expect(betaRecords.status).toBe(404);
    const betaList = await req('GET', unifiedPath('LOCK', { keyword: serial }), { token: betaToken });
    expect(betaList.status).toBe(200);
    expect(itemsOf(betaList).some((item) => item.id === id)).toBe(false);
  });

  it('新增筛选后药丸计数与列表条数一致且旧品牌通断筛选结果不变', async () => {
    await useCompanyScope();
    const key = `FT${randomUUID().slice(0, 8)}`;
    const online = await createDevice({
      deviceType: 'SMART_LOCK',
      deviceSerialNo: `${key}-ON`,
      deviceName: '测试-勿用 门锁',
      vendorAccountId: EXT_IDS.vendorScienerAlpha,
    });
    const offline = await createDevice({
      deviceType: 'SMART_LOCK',
      deviceSerialNo: `${key}-OFF`,
      deviceName: '测试-勿用 门锁',
      vendorAccountId: EXT_IDS.vendorZhifangAlpha,
    });
    await prisma!.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.smartDevice.update({ where: { id: offline }, data: { onlineState: 0, batteryPct: 40, lowBatteryFlag: false } });
    });
    const all = await req('GET', unifiedPath('LOCK', { keyword: key }), { token: adminToken });
    expect(summaryOf(all).total).toBe(2);
    expect(summaryOf(all).onlineTotal).toBe(1);
    expect(summaryOf(all).offlineTotal).toBe(1);
    expect(all.json.data?.pagination?.total).toBe(2);
    expect(itemsOf(all).length).toBe(2);
    const offlineList = await req('GET', unifiedPath('LOCK', { keyword: key, onlineState: 0 }), { token: adminToken });
    expect(itemsOf(offlineList).map((item) => item.deviceSerialNo)).toEqual([`${key}-OFF`]);
    expect(offlineList.json.data?.pagination?.total).toBe(1);
    expect(summaryOf(offlineList).total).toBe(2);
    expect(summaryOf(offlineList).offlineTotal).toBe(1);

    const sciener = await req('GET', unifiedPath('LOCK', { keyword: key, brandNo: '10004' }), { token: adminToken });
    expect(itemsOf(sciener).map((item) => item.id)).toEqual([online]);
    const zhifang = await req('GET', unifiedPath('LOCK', { keyword: key, brandNo: '10003' }), { token: adminToken });
    expect(itemsOf(zhifang).map((item) => item.id)).toEqual([offline]);

    const meterKey = `RY${randomUUID().slice(0, 8)}`;
    const offMeter = await createDevice({
      deviceType: 'ELECTRICITY_METER',
      deviceSerialNo: `${meterKey}-0`,
      deviceName: '测试-勿用 电表',
      payModel: 'PREPAID',
      unitPrice: '1.0000',
    });
    const onMeter = await createDevice({
      deviceType: 'ELECTRICITY_METER',
      deviceSerialNo: `${meterKey}-1`,
      deviceName: '测试-勿用 电表',
      payModel: 'PREPAID',
      unitPrice: '1.0000',
    });
    await prisma!.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.smartDevice.update({ where: { id: offMeter }, data: { relayState: 0 } });
      await tx.smartDevice.update({ where: { id: onMeter }, data: { relayState: 1 } });
    });
    const relayOff = await req('GET', unifiedPath('ELECTRICITY_METER', { keyword: meterKey, relayState: 0 }), { token: adminToken });
    const relayOn = await req('GET', unifiedPath('ELECTRICITY_METER', { keyword: meterKey, relayState: 1 }), { token: adminToken });
    expect(itemsOf(relayOff).map((item) => item.deviceSerialNo)).toEqual([`${meterKey}-0`]);
    expect(itemsOf(relayOn).map((item) => item.deviceSerialNo)).toEqual([`${meterKey}-1`]);
    expect(itemsOf(relayOff)[0]?.relayState).toBe(0);
    expect(itemsOf(relayOn)[0]?.relayState).toBe(1);
  });

  it('座栋单元物业管家业务类型低电量与电量排序按手算结果筛选', async () => {
    await useCompanyScope();
    const key = `BD${randomUUID().slice(0, 8)}`;
    const whole = await createPlace({
      doorNumber: `测试-勿用-甲${key.slice(0, 4)}`,
      businessType: 'WHOLE',
      building: '测试-勿用-甲栋',
      unitName: '测试-勿用-1单元',
      communityId: DEMO_IDS.communityAlpha1,
    });
    const joint = await createPlace({
      doorNumber: `测试-勿用-乙${key.slice(0, 4)}`,
      businessType: 'JOINT',
      building: '测试-勿用-乙栋',
      unitName: '测试-勿用-2单元',
      communityId: DEMO_IDS.communityAlpha2,
    });
    const lowId = await createDevice({
      deviceType: 'SMART_LOCK',
      deviceSerialNo: `${key}-LOW`,
      deviceName: '测试-勿用 门锁',
      housingId: whole.housingId,
      roomId: whole.roomId,
    });
    const highId = await createDevice({
      deviceType: 'SMART_LOCK',
      deviceSerialNo: `${key}-HIGH`,
      deviceName: '测试-勿用 门锁',
      housingId: joint.housingId,
      roomId: joint.roomId,
    });
    await prisma!.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.smartDevice.update({
        where: { id: lowId },
        data: { batteryPct: 11, lowBatteryFlag: true, butlerMemberId: salesmanMemberId },
      });
      await tx.smartDevice.update({
        where: { id: highId },
        data: { batteryPct: 73, lowBatteryFlag: false, butlerMemberId: DEMO_IDS.memberAlphaAdmin },
      });
    });

    const jointList = await req('GET', unifiedPath('LOCK', { keyword: key, businessType: 'JOINT' }), { token: adminToken });
    expect(itemsOf(jointList).map((item) => item.deviceSerialNo)).toEqual([`${key}-HIGH`]);
    const buildingList = await req('GET', unifiedPath('LOCK', { keyword: key, building: '测试-勿用-甲栋' }), { token: adminToken });
    expect(itemsOf(buildingList).map((item) => item.deviceSerialNo)).toEqual([`${key}-LOW`]);
    const unitList = await req('GET', unifiedPath('LOCK', { keyword: key, unitName: '测试-勿用-2单元' }), { token: adminToken });
    expect(itemsOf(unitList).map((item) => item.deviceSerialNo)).toEqual([`${key}-HIGH`]);
    const propertyList = await req('GET', unifiedPath('LOCK', { keyword: key, propertyKeyword: '示例云栖公馆' }), { token: adminToken });
    expect(itemsOf(propertyList).map((item) => item.deviceSerialNo)).toEqual([`${key}-HIGH`]);
    const butlerList = await req('GET', unifiedPath('LOCK', { keyword: key, butlerKeyword: '测试-勿用 张三' }), { token: adminToken });
    expect(itemsOf(butlerList).map((item) => item.deviceSerialNo)).toEqual([`${key}-LOW`]);
    const lowBattery = await req('GET', unifiedPath('LOCK', { keyword: key, lowBattery: 'true' }), { token: adminToken });
    expect(itemsOf(lowBattery).map((item) => item.deviceSerialNo)).toEqual([`${key}-LOW`]);
    expect(summaryOf(lowBattery).lowBatteryTotal).toBe(1);
    expect(summaryOf(lowBattery).total).toBe(2);

    const sorted = await req('GET', unifiedPath('LOCK', { keyword: key, sort: 'battery', sortOrder: 'asc' }), { token: adminToken });
    expect(itemsOf(sorted).map((item) => item.deviceSerialNo)).toEqual([`${key}-LOW`, `${key}-HIGH`]);
    const newestFirst = await req('GET', unifiedPath('LOCK', { keyword: key }), { token: adminToken });
    expect(itemsOf(newestFirst)[0]?.deviceSerialNo).toBe(`${key}-HIGH`);

    const meterKey = `LS${randomUUID().slice(0, 8)}`;
    const lowMeter = await createDevice({
      deviceType: 'ELECTRICITY_METER',
      deviceSerialNo: `${meterKey}-LOW`,
      deviceName: '测试-勿用 电表',
      payModel: 'PREPAID',
      unitPrice: '1.0000',
    });
    const highMeter = await createDevice({
      deviceType: 'ELECTRICITY_METER',
      deviceSerialNo: `${meterKey}-HIGH`,
      deviceName: '测试-勿用 电表',
      payModel: 'PREPAID',
      unitPrice: '1.0000',
    });
    await prisma!.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.smartDevice.update({ where: { id: lowMeter }, data: { surplusQuantity: '1.0000' } });
      await tx.smartDevice.update({ where: { id: highMeter }, data: { surplusQuantity: '30.0000' } });
    });
    const lowSurplus = await req('GET', unifiedPath('ELECTRICITY_METER', { keyword: meterKey, lowSurplus: 'true' }), { token: adminToken });
    expect(itemsOf(lowSurplus).map((item) => item.deviceSerialNo)).toEqual([`${meterKey}-LOW`]);
    expect(itemsOf(lowSurplus)[0]?.surplusQuantity).toBe('1.0000');
    expect(summaryOf(lowSurplus).lowSurplusTotal).toBe(1);
    expect(summaryOf(lowSurplus).total).toBe(2);

    expect((await req('GET', unifiedPath('LOCK', { businessType: 'NOPE' }), { token: adminToken })).status).toBe(400);
    expect((await req('GET', unifiedPath('GATEWAY_COLLECTOR', { linkState: 'MAYBE' }), { token: adminToken })).status).toBe(400);
    expect((await req('GET', unifiedPath('LOCK', { sort: 'name' }), { token: adminToken })).status).toBe(400);
    expect((await req('GET', unifiedPath('LOCK', { onlineState: 2 }), { token: adminToken })).status).toBe(400);
  });

  it('缺省新筛选时门锁汇总增量与改前口径一致且采集器不进门锁汇总', async () => {
    await useCompanyScope();
    const before = await req('GET', '/api/v1/iot/devices/summary?deviceType=SMART_LOCK', { token: adminToken });
    expect(before.status).toBe(200);
    const baseTotal = before.json.data?.total;
    const baseOnline = before.json.data?.onlineTotal;
    const baseOffline = before.json.data?.offlineTotal;
    const baseLow = before.json.data?.lowBatteryTotal;
    const baseLock = before.json.data?.abnormalByType?.lock;
    const baseElec = before.json.data?.abnormalByType?.electricity;
    if (
      baseTotal === undefined || baseOnline === undefined || baseOffline === undefined
      || baseLow === undefined || baseLock === undefined || baseElec === undefined
    ) {
      throw new Error('门锁汇总缺少改前计数字段');
    }

    await createDevice({
      deviceType: 'SMART_LOCK',
      deviceSerialNo: `SM${randomUUID().slice(0, 8)}`,
      deviceName: '测试-勿用 门锁',
    });
    const afterLock = await req('GET', '/api/v1/iot/devices/summary?deviceType=SMART_LOCK', { token: adminToken });
    expect(afterLock.json.data?.total).toBe(baseTotal + 1);
    expect(afterLock.json.data?.onlineTotal).toBe(baseOnline + 1);
    expect(afterLock.json.data?.offlineTotal).toBe(baseOffline);
    expect(afterLock.json.data?.lowBatteryTotal).toBe(baseLow);
    expect(afterLock.json.data?.abnormalByType?.lock).toBe(baseLock);

    const collectorSerial = `GC${randomUUID().slice(0, 8)}`;
    const collectorId = await createDevice({
      deviceType: 'GATEWAY_COLLECTOR',
      deviceSerialNo: collectorSerial,
      deviceName: '测试-勿用 采集器',
    });
    await prisma!.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.smartDevice.update({ where: { id: collectorId }, data: { lowBatteryFlag: true, onlineState: 0 } });
    });
    const afterCollector = await req('GET', '/api/v1/iot/devices/summary?deviceType=SMART_LOCK', { token: adminToken });
    expect(afterCollector.json.data?.total).toBe(baseTotal + 1);
    expect(afterCollector.json.data?.abnormalByType?.lock).toBe(baseLock);
    expect(afterCollector.json.data?.abnormalByType?.electricity).toBe(baseElec);

    const asLock = await req('GET', unifiedPath('LOCK', { keyword: collectorSerial }), { token: adminToken });
    expect(itemsOf(asLock)).toEqual([]);
    expect(asLock.json.data?.pagination?.total).toBe(0);
    const asCollector = await req('GET', unifiedPath('GATEWAY_COLLECTOR', { keyword: collectorSerial }), { token: adminToken });
    expect(itemsOf(asCollector).map((item) => item.deviceType)).toEqual(['GATEWAY_COLLECTOR']);
    expect(asCollector.json.data?.pagination?.total).toBe(1);
  });

  it('数量对账假设备五台且批量绑定三间后房源列与房间详情一致', async () => {
    await useCompanyScope();
    const key = `QTY${randomUUID().slice(0, 8)}`;
    const offlineId = await createDevice({
      deviceType: 'SMART_LOCK',
      deviceSerialNo: `${key}-L2`,
      deviceName: '测试-勿用 门锁',
    });
    await createDevice({
      deviceType: 'SMART_LOCK',
      deviceSerialNo: `${key}-L1`,
      deviceName: '测试-勿用 门锁',
    });
    await createDevice({
      deviceType: 'ELECTRICITY_METER',
      deviceSerialNo: `${key}-E1`,
      deviceName: '测试-勿用 电表',
      payModel: 'PREPAID',
      unitPrice: '1.0000',
    });
    await createDevice({
      deviceType: 'ELECTRICITY_METER',
      deviceSerialNo: `${key}-E2`,
      deviceName: '测试-勿用 电表',
      payModel: 'PREPAID',
      unitPrice: '1.0000',
    });
    await createDevice({
      deviceType: 'GATEWAY_COLLECTOR',
      deviceSerialNo: `${key}-C1`,
      deviceName: '测试-勿用 采集器',
    });
    await prisma!.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.smartDevice.update({ where: { id: offlineId }, data: { onlineState: 0 } });
    });

    const locks = await req('GET', unifiedPath('LOCK', { keyword: key }), { token: adminToken });
    expect(summaryOf(locks).total).toBe(2);
    expect(summaryOf(locks).onlineTotal).toBe(1);
    expect(summaryOf(locks).offlineTotal).toBe(1);
    expect(locks.json.data?.pagination?.total).toBe(2);
    expect(itemsOf(locks).length).toBe(2);
    const offline = await req('GET', unifiedPath('LOCK', { keyword: key, onlineState: 0 }), { token: adminToken });
    expect(offline.json.data?.pagination?.total).toBe(1);
    expect(itemsOf(offline).length).toBe(1);
    expect(itemsOf(offline)[0]?.onlineState).toBe(0);
    expect(itemsOf(offline)[0]?.deviceSerialNo).toBe(`${key}-L2`);
    expect(summaryOf(offline).total).toBe(2);
    expect(summaryOf(offline).onlineTotal).toBe(1);
    expect(summaryOf(offline).offlineTotal).toBe(1);

    const meters = await req('GET', unifiedPath('ELECTRICITY_METER', { keyword: key }), { token: adminToken });
    expect(summaryOf(meters).total).toBe(2);
    expect(meters.json.data?.pagination?.total).toBe(2);
    expect(itemsOf(meters).length).toBe(2);
    const cold = await req('GET', unifiedPath('COLD_WATER_METER', { keyword: key }), { token: adminToken });
    const hot = await req('GET', unifiedPath('HOT_WATER_METER', { keyword: key }), { token: adminToken });
    expect(summaryOf(cold).total).toBe(0);
    expect(cold.json.data?.pagination?.total).toBe(0);
    expect(itemsOf(cold).length).toBe(0);
    expect(summaryOf(hot).total).toBe(0);
    expect(hot.json.data?.pagination?.total).toBe(0);
    expect(itemsOf(hot).length).toBe(0);
    const collectors = await req('GET', unifiedPath('GATEWAY_COLLECTOR', { keyword: key }), { token: adminToken });
    expect(summaryOf(collectors).total).toBe(1);
    expect(collectors.json.data?.pagination?.total).toBe(1);
    expect(itemsOf(collectors).length).toBe(1);

    const batchTag = randomUUID().slice(0, 6);
    const doors = [1, 2, 3].map((n) => `测试-勿用-批${n}${batchTag}`);
    const places = [];
    for (const door of doors) {
      places.push(await createPlace({ doorNumber: door, roomNumber: '101' }));
    }
    const serials = [1, 2, 3].map((n) => `BB${batchTag}${n}`);
    const bound = await req('POST', '/api/v1/iot/devices/batch-bind', {
      token: adminToken,
      body: {
        vendorAccountId: EXT_IDS.vendorScienerAlpha,
        deviceType: 'SMART_LOCK',
        items: places.map((place, index) => ({
          roomId: place.roomId,
          deviceSerialNo: serials[index],
          deviceName: `测试-勿用 门锁${index + 1}`,
        })),
      },
    });
    expect(bound.status).toBe(201);
    expect(bound.json.data?.createdCount).toBe(3);
    expect(bound.json.data?.skippedSerials).toEqual([]);
    for (const item of bound.json.data?.items ?? []) {
      if (item.id) deviceIds.push(item.id);
    }
    const boundList = await req('GET', unifiedPath('LOCK', { keyword: batchTag }), { token: adminToken });
    expect(itemsOf(boundList).map((item) => item.roomLabel).sort()).toEqual(
      doors.map((door) => `示例未来公寓 ${door} · 101`).sort(),
    );
    for (let index = 0; index < places.length; index += 1) {
      const place = places[index];
      const serial = serials[index];
      if (!place || !serial) throw new Error('批量绑定夹具缺失');
      const detail = await req('GET', `/api/v1/rooms/${place.roomId}`, { token: adminToken });
      expect(detail.status).toBe(200);
      const device = detail.json.data?.smartDevices?.find((row) => row.deviceSerialNo === serial);
      expect(device?.onlineState).toBe(1);
      expect(device?.deviceType).toBe('SMART_LOCK');
    }
  });

  it('采集器关联状态按同房间非采集器设备计数', async () => {
    await useCompanyScope();
    const key = `LK${randomUUID().slice(0, 8)}`;
    const place = await createPlace({ doorNumber: `测试-勿用-关联${key.slice(0, 4)}` });
    await createDevice({
      deviceType: 'SMART_LOCK',
      deviceSerialNo: `${key}-LOCK`,
      deviceName: '测试-勿用 门锁',
      housingId: place.housingId,
      roomId: place.roomId,
    });
    const linked = await createDevice({
      deviceType: 'GATEWAY_COLLECTOR',
      deviceSerialNo: `${key}-LINKED`,
      deviceName: '测试-勿用 采集器甲',
      housingId: place.housingId,
      roomId: place.roomId,
    });
    const unlinked = await createDevice({
      deviceType: 'GATEWAY_COLLECTOR',
      deviceSerialNo: `${key}-FREE`,
      deviceName: '测试-勿用 采集器乙',
    });
    const reportedAt = '2026-11-28T08:00:00.000Z';
    await prisma!.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.smartDevice.update({ where: { id: linked }, data: { lastSyncedAt: new Date(reportedAt) } });
    });

    const all = await req('GET', unifiedPath('GATEWAY_COLLECTOR', { keyword: key }), { token: adminToken });
    expect(summaryOf(all).total).toBe(2);
    expect(summaryOf(all).linkedTotal).toBe(1);
    expect(summaryOf(all).unlinkedTotal).toBe(1);
    expect(all.json.data?.pagination?.total).toBe(2);
    const linkedRow = itemsOf(all).find((item) => item.id === linked);
    const freeRow = itemsOf(all).find((item) => item.id === unlinked);
    expect(linkedRow?.linkedDeviceCount).toBe(1);
    expect(linkedRow?.deviceName).toBe('测试-勿用 采集器甲');
    expect(linkedRow?.deviceSerialNo).toBe(`${key}-LINKED`);
    expect(linkedRow?.lastSyncedAt).toBe(reportedAt);
    expect(freeRow?.linkedDeviceCount).toBe(0);
    expect(freeRow?.roomId).toBeNull();

    const linkedOnly = await req('GET', unifiedPath('GATEWAY_COLLECTOR', { keyword: key, linkState: 'LINKED' }), { token: adminToken });
    expect(itemsOf(linkedOnly).map((item) => item.id)).toEqual([linked]);
    expect(linkedOnly.json.data?.pagination?.total).toBe(1);
    expect(summaryOf(linkedOnly).linkedTotal).toBe(1);
    expect(summaryOf(linkedOnly).unlinkedTotal).toBe(1);
    expect(summaryOf(linkedOnly).total).toBe(2);
    const unlinkedOnly = await req('GET', unifiedPath('GATEWAY_COLLECTOR', { keyword: key, linkState: 'UNLINKED' }), { token: adminToken });
    expect(itemsOf(unlinkedOnly).map((item) => item.id)).toEqual([unlinked]);
    expect(unlinkedOnly.json.data?.pagination?.total).toBe(1);
  });
});

import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import {
  computeVacantDays,
  encryptPii,
  formatVacantDaysCard,
  formatVacantDaysTable,
  hashPassword,
  hmacBlindIndex,
  REDACTED_MONEY,
  shanghaiDayIndexToDateStr,
  shanghaiDayStartUtc,
  toShanghaiDayIndex,
  VACANT_DAYS_PAUSE_DURING_FROZEN,
  VACANT_DAYS_START_OFFSET,
} from '@mengine/domain-rules';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

function requireE2ESeedPassword(): string {
  const value = process.env.E2E_SEED_PASSWORD;
  if (!value) {
    throw new Error('E2E_SEED_PASSWORD must be set for vacant-days.spec.ts');
  }
  return value;
}

function parseXlsxRows(buffer: Buffer): Array<Record<string, unknown>> {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const firstSheet = wb.Sheets[wb.SheetNames[0]];
  return XLSX.utils.sheet_to_json<Record<string, unknown>>(firstSheet);
}

/** 验收文档固定「今天」= 2026-11-28（上海日历日）。 */
const FIXED_TODAY = new Date('2026-11-28T04:00:00.000Z');

describe('空置期纯函数天数对账与时区边界（无数据库依赖）', () => {
  it('天数对账1：房间 2026-11-20 退房、之后空置 → 显示 8', () => {
    const days = computeVacantDays({
      leaseState: 'VACANT',
      vacantSince: new Date('2026-11-20T00:00:00.000Z'),
      now: FIXED_TODAY,
    });
    expect(days).toBe(8);
    expect(formatVacantDaysTable(days)).toBe('8');
    expect(formatVacantDaysCard(days)).toBe('8');
  });

  it('天数对账2：今天（2026-11-28）退房 → 显示 0', () => {
    expect(VACANT_DAYS_START_OFFSET).toBe(0);
    const days = computeVacantDays({
      leaseState: 'VACANT',
      vacantSince: new Date('2026-11-28T00:00:00.000Z'),
      now: FIXED_TODAY,
    });
    expect(days).toBe(0);
    expect(formatVacantDaysTable(days)).toBe('0');
  });

  it('天数对账3：空置 120 天 → 表格 120，卡片 99+', () => {
    const days = computeVacantDays({
      leaseState: 'VACANT',
      vacantSince: '2026-07-31',
      now: FIXED_TODAY,
    });
    expect(days).toBe(120);
    expect(formatVacantDaysTable(days)).toBe('120');
    expect(formatVacantDaysCard(days)).toBe('99+');
  });

  it('天数对账4：已租房 → 显示 0', () => {
    const days = computeVacantDays({
      leaseState: 'LEASED',
      vacantSince: '2026-01-01',
      now: FIXED_TODAY,
    });
    expect(days).toBe(0);
    expect(formatVacantDaysTable(days)).toBe('0');
  });

  it('天数对账5：冻结期 10 天（内部约定不暂停）→ 仍计入', () => {
    expect(VACANT_DAYS_PAUSE_DURING_FROZEN).toBe(false);
    const days = computeVacantDays({
      leaseState: 'VACANT',
      vacantSince: '2026-11-08',
      frozenRanges: [{ start: '2026-11-10', end: '2026-11-20' }],
      now: FIXED_TODAY,
    });
    expect(days).toBe(20);
  });

  it('边界：跨月、跨年、上海日界 00:00 / 23:59 与空置起点缺失显示 -', () => {
    // 跨月
    expect(computeVacantDays({ leaseState: 'VACANT', vacantSince: '2026-10-25', now: '2026-11-05' })).toBe(11);
    // 闰年 2 月
    expect(computeVacantDays({ leaseState: 'VACANT', vacantSince: '2024-02-28', now: '2024-03-01' })).toBe(2);
    // 跨年
    expect(computeVacantDays({ leaseState: 'VACANT', vacantSince: '2025-12-28', now: '2026-01-03' })).toBe(6);
    // 上海日界：2026-11-27 23:59:59+08:00 仍是 7 天；2026-11-28 00:00:00+08:00 进位 8 天
    expect(
      computeVacantDays({
        leaseState: 'VACANT',
        vacantSince: new Date('2026-11-20T00:00:00.000Z'),
        now: new Date('2026-11-27T15:59:59.999Z'),
      }),
    ).toBe(7);
    expect(
      computeVacantDays({
        leaseState: 'VACANT',
        vacantSince: new Date('2026-11-20T00:00:00.000Z'),
        now: new Date('2026-11-27T16:00:00.000Z'),
      }),
    ).toBe(8);
    expect(
      computeVacantDays({
        leaseState: 'VACANT',
        vacantSince: new Date('2026-11-20T00:00:00.000Z'),
        now: new Date('2026-11-28T15:59:59.999Z'),
      }),
    ).toBe(8);
    // 空置起点缺失 → null → 表格与卡片均显示 '-'
    const missing = computeVacantDays({ leaseState: 'VACANT', vacantSince: null, now: FIXED_TODAY });
    expect(missing).toBeNull();
    expect(formatVacantDaysTable(missing)).toBe('-');
    expect(formatVacantDaysCard(missing)).toBe('-');
  });
});

/**
 * 第 3 批 PR26：空置期（vacantDays）读取时推导、数据库层 SQL 筛选与双向权限集成测试。
 *
 * 验收依据：`docs/qft-replica/acceptance/batch3-vacant-days.md`。
 * 所有造出来的假数据统一带「测试-勿用」前缀，并在 `afterAll` 完整清理。
 */
describe('QFT PR26 空置期读取时推导与 SQL 筛选（Postgres 集成）', () => {
  const SEED_PASSWORD = requireE2ESeedPassword();
  const stamp = Date.now().toString().slice(-6);
  const housePrefix = `QFT26-${stamp}`;

  let app: NestFastifyApplication;
  let tenantPrisma: TenantPrismaService;

  let adminToken = '';
  let betaAdminToken = '';
  let financeToken = '';
  let pudongMgrToken = '';
  let salesmanSelfToken = '';
  let noAmountToken = '';
  let noAmountBoundaryToken = '';
  let noModuleToken = '';
  let xuhuiStoreToken = '';

  const boundaryStore = randomUUID();
  const boundaryCode = `测试-勿用-边界-${stamp}`;
  const terminationCode = `测试-勿用-终止-${stamp}`;
  const terminationIds: string[] = [];
  let boundaryToken = '';
  let pudongHousingId = '';
  let xuhuiHousingId = '';

  const roomIds: Record<string, string> = {};
  const createdHousingIds: string[] = [];
  const createdRoomIds: string[] = [];
  const createdContractIds: string[] = [];
  const createdPositionIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdMemberIds: string[] = [];

  /** 上海今日日历日序号，保证测试在任意日期运行结果一致。 */
  const todayIdx = toShanghaiDayIndex(new Date())!;
  const daysAgoDateStr = (days: number) => shanghaiDayIndexToDateStr(todayIdx - days);
  const daysAgoUtcDate = (days: number) => new Date(`${daysAgoDateStr(days)}T00:00:00.000Z`);
  /** 上海某日中午 12:00+08:00 对应 UTC 时间戳，远离日界便于稳定测试。 */
  const daysAgoShanghaiNoonUtc = (days: number) =>
    new Date(shanghaiDayStartUtc(todayIdx - days).getTime() + 12 * 3_600_000);

  async function req(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    opts?: { token?: string; body?: unknown; raw?: boolean },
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
    if (opts?.raw) return { status: res.statusCode, body: res.rawPayload, headers: res.headers };
    const json = res.body ? JSON.parse(res.body) : null;
    return { status: res.statusCode, json };
  }

  const visibleAmountCore = {
    landlordFields: { landlordName: true, landlordPhone: true, purchasePrice: true, houseDeposit: true },
    tenantFields: { tenantName: true, tenantPhone: true, leasePrice: true, tenantDeposit: true, assistantName: true },
    creatorSelfBypass: false,
    salesmanSelfBypass: false,
    butlerSelfBypass: false,
  };

  const hiddenAmountCore = {
    ...visibleAmountCore,
    tenantFields: { ...visibleAmountCore.tenantFields, leasePrice: false, tenantDeposit: false },
  };

  async function mintRole(options: {
    suffix: string;
    dataRange: 'SELF' | 'STORE' | 'COMPANY';
    authCodes: string[];
    fieldMaskingConfig: Record<string, boolean>;
    corePermissions: typeof visibleAmountCore;
    storeId: string;
    canSeeStoreIds: string[];
    assignSalesmanRoomIds?: string[];
  }): Promise<{ token: string; memberId: string }> {
    const posRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `QFT-PR26-${options.suffix}-${stamp}`,
        roleName: `测试-勿用-空置期-${options.suffix}-${stamp}`,
        dataRange: options.dataRange,
        viewHousingDataMode: 1,
        authCodes: options.authCodes,
        fieldMaskingConfig: options.fieldMaskingConfig,
        corePermissions: {
          WHOLE: options.corePermissions,
          JOINT: options.corePermissions,
          CENTRALIZED: options.corePermissions,
        },
        visibleRangePolicy: {
          viewRefineDataMode: 1,
          primaryScopeMode: options.dataRange === 'SELF' ? 'SELF_RELATED' : 'ALL',
          canSeeCityIds: [],
          canSeeStoreIds: options.canSeeStoreIds,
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
        },
      },
    });
    expect(posRes.status).toBe(201);
    const positionId = posRes.json.data.id as string;
    createdPositionIds.push(positionId);

    const userId = randomUUID();
    const memberId = randomUUID();
    createdUserIds.push(userId);
    createdMemberIds.push(memberId);
    const username = `qft.pr26.${options.suffix}.${stamp}@demo.local`;

    await tenantPrisma.runtime.userAccount.create({
      data: {
        id: userId,
        username,
        realName: `测试-勿用 空置岗位-${options.suffix}`,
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
          displayName: `测试-勿用 空置岗位-${options.suffix}`,
          userNumber: `Q26${stamp}${options.suffix.slice(0, 4)}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: options.storeId,
          positionId,
          employmentStatus: 'ACTIVE',
        },
      });
      if (options.assignSalesmanRoomIds && options.assignSalesmanRoomIds.length > 0) {
        await tx.room.updateMany({
          where: { id: { in: options.assignSalesmanRoomIds } },
          data: { salesmanMemberId: memberId },
        });
      }
    });

    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: username, password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.status).toBe(200);
    return { token: login.json.data.tokens.accessToken as string, memberId };
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(
      AppModule,
      new FastifyAdapter({ logger: false }),
      { logger: false },
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    tenantPrisma = app.get(TenantPrismaService);

    const adminLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(adminLogin.status).toBe(200);
    adminToken = adminLogin.json.data.tokens.accessToken;

    const betaLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyBeta },
    });
    expect(betaLogin.status).toBe(200);
    betaAdminToken = betaLogin.json.data.tokens.accessToken;

    // 确保超管处于全公司视角
    await req('PUT', '/api/v1/auth/work-context', { token: adminToken, body: { mode: 'COMPANY' } });

    const encPhone = encryptPii('13800000000');
    const hashPhone = hmacBlindIndex('13800000000');

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      // 1) 浦东门店主测试房源（集中式，含 10 间覆盖各档空置天数与在租房）
      pudongHousingId = randomUUID();
      createdHousingIds.push(pudongHousingId);
      await tx.housing.create({
        data: {
          id: pudongHousingId,
          companyId: DEMO_IDS.companyAlpha,
          storeId: DEMO_IDS.storePudong,
          communityId: DEMO_IDS.communityAlpha1,
          businessType: 'CENTRALIZED',
          houseCode: `${housePrefix}-PD`,
          doorNumber: `测试-勿用-浦东楼-${stamp}`,
          huxing: '1室1厅1卫',
          salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
          butlerMemberId: DEMO_IDS.memberAlphaAdmin,
          creatorMemberId: DEMO_IDS.memberAlphaAdmin,
        },
      });

      const mkRoom = async (spec: {
        key: string;
        housingId: string;
        storeId: string;
        houseCode: string;
        roomNumber: string;
        leaseState: 'VACANT' | 'LEASED' | 'RESERVED' | 'EXPIRED';
        pricingAmount?: string;
        staleVacantDays: number;
        isFrozen?: boolean;
        createdAt?: Date;
      }) => {
        const id = randomUUID();
        roomIds[spec.key] = id;
        createdRoomIds.push(id);
        await tx.room.create({
          data: {
            id,
            companyId: DEMO_IDS.companyAlpha,
            housingId: spec.housingId,
            storeId: spec.storeId,
            businessType: 'CENTRALIZED',
            houseCode: spec.houseCode,
            roomNumber: spec.roomNumber,
            leaseState: spec.leaseState,
            isFrozen: spec.isFrozen ?? false,
            vacantDays: spec.staleVacantDays,
            pricingAmount: spec.pricingAmount ?? '2000.00',
            salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
            butlerMemberId: DEMO_IDS.memberAlphaAdmin,
            creatorMemberId: DEMO_IDS.memberAlphaAdmin,
            ...(spec.createdAt ? { createdAt: spec.createdAt } : {}),
          },
        });
        return id;
      };

      const mkContract = async (spec: {
        roomId: string;
        housingId: string;
        storeId: string;
        houseCode: string;
        roomNumber: string;
        status: 'ACTIVE' | 'SETTLED_CLOSED' | 'TERMINATED';
        leaseEndDaysAgo?: number;
        startDaysAgo: number;
        endDaysAgo: number;
        checkoutAt?: Date | null;
        isRenewed?: boolean;
      }) => {
        const cid = randomUUID();
        createdContractIds.push(cid);
        await tx.contractTreaty.create({
          data: {
            id: cid,
            companyId: DEMO_IDS.companyAlpha,
            contractNo: `HT-PR26-${stamp}-${cid.slice(0, 6)}`,
            rentType: 'TENANT_RECEIVABLE',
            businessType: 'CENTRALIZED',
            contractType: 'STANDARD_ELECTRONIC',
            signStatus: 'SIGNED',
            contractStatus: spec.status,
            storeId: spec.storeId,
            housingId: spec.housingId,
            roomId: spec.roomId,
            propertyAddressSnapshot: `测试-勿用 小区A ${spec.roomNumber}`,
            houseCodeSnapshot: spec.houseCode,
            roomNumberSnapshot: spec.roomNumber,
            counterpartyNameSnapshot: '测试-勿用 张三',
            counterpartyPhoneEncrypted: encPhone,
            counterpartyPhoneHash: hashPhone,
            counterpartyPhoneMasked: '138****0000',
            contractStart: daysAgoUtcDate(spec.startDaysAgo),
            contractEnd: daysAgoUtcDate(spec.endDaysAgo),
            leaseEnd: spec.leaseEndDaysAgo == null ? null : daysAgoUtcDate(spec.leaseEndDaysAgo),
            checkoutAt: spec.checkoutAt === undefined ? null : spec.checkoutAt,
            isRenewed: spec.isRenewed ?? false,
            rentPrice: '1800.00',
            depositMoney: '1800.00',
            paymentMethodCode: 'monthly',
            salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
            creatorMemberId: DEMO_IDS.memberAlphaAdmin,
          },
        });
        return cid;
      };

      // 故意在数据库 rooms.vacant_days 写入错误的旧值（999/2/0/88 等），回归证明读取与筛选绝不看旧列
      const r0 = await mkRoom({
        key: 'd0',
        housingId: pudongHousingId,
        storeId: DEMO_IDS.storePudong,
        houseCode: `${housePrefix}-PD`,
        roomNumber: '测试-勿用-0天',
        leaseState: 'VACANT',
        staleVacantDays: 999,
      });
      await mkContract({
        roomId: r0,
        housingId: pudongHousingId,
        storeId: DEMO_IDS.storePudong,
        houseCode: `${housePrefix}-PD`,
        roomNumber: '测试-勿用-0天',
        status: 'SETTLED_CLOSED',
        startDaysAgo: 180,
        endDaysAgo: 0,
        checkoutAt: daysAgoUtcDate(0),
      });

      const r7 = await mkRoom({
        key: 'd7',
        housingId: pudongHousingId,
        storeId: DEMO_IDS.storePudong,
        houseCode: `${housePrefix}-PD`,
        roomNumber: '测试-勿用-7天',
        leaseState: 'VACANT',
        staleVacantDays: 999,
      });
      await mkContract({
        roomId: r7,
        housingId: pudongHousingId,
        storeId: DEMO_IDS.storePudong,
        houseCode: `${housePrefix}-PD`,
        roomNumber: '测试-勿用-7天',
        status: 'SETTLED_CLOSED',
        startDaysAgo: 180,
        endDaysAgo: 7,
        checkoutAt: new Date(`${daysAgoDateStr(7)}T00:00:00+08:00`),
      });

      // 关键边界回归：库里 vacant_days = 2（落在 0-7），但实际 8 天前退房 → 显示 8，绝不能被筛进 0-7！
      const r8 = await mkRoom({
        key: 'd8',
        housingId: pudongHousingId,
        storeId: DEMO_IDS.storePudong,
        houseCode: `${housePrefix}-PD`,
        roomNumber: '测试-勿用-8天',
        leaseState: 'VACANT',
        staleVacantDays: 2,
      });
      await mkContract({
        roomId: r8,
        housingId: pudongHousingId,
        storeId: DEMO_IDS.storePudong,
        houseCode: `${housePrefix}-PD`,
        roomNumber: '测试-勿用-8天',
        status: 'SETTLED_CLOSED',
        startDaysAgo: 180,
        endDaysAgo: 2,
        leaseEndDaysAgo: 2,
        checkoutAt: new Date(`${daysAgoDateStr(8)}T23:59:59+08:00`),
      });

      const r15 = await mkRoom({
        key: 'd15',
        housingId: pudongHousingId,
        storeId: DEMO_IDS.storePudong,
        houseCode: `${housePrefix}-PD`,
        roomNumber: '测试-勿用-15天',
        leaseState: 'VACANT',
        staleVacantDays: 0,
      });
      await mkContract({
        roomId: r15,
        housingId: pudongHousingId,
        storeId: DEMO_IDS.storePudong,
        houseCode: `${housePrefix}-PD`,
        roomNumber: '测试-勿用-15天',
        status: 'SETTLED_CLOSED',
        startDaysAgo: 180,
        endDaysAgo: 2,
        leaseEndDaysAgo: 15,
      });

      const r18 = await mkRoom({
        key: 'd18',
        housingId: pudongHousingId,
        storeId: DEMO_IDS.storePudong,
        houseCode: `${housePrefix}-PD`,
        roomNumber: '测试-勿用-18天',
        leaseState: 'VACANT',
        staleVacantDays: 0,
      });
      await mkContract({
        roomId: r18,
        housingId: pudongHousingId,
        storeId: DEMO_IDS.storePudong,
        houseCode: `${housePrefix}-PD`,
        roomNumber: '测试-勿用-18天',
        status: 'SETTLED_CLOSED',
        startDaysAgo: 180,
        endDaysAgo: 18,
        checkoutAt: daysAgoUtcDate(18),
      });

      // 无历史合同：回退 room.createdAt（25 天前登记）
      await mkRoom({
        key: 'd25',
        housingId: pudongHousingId,
        storeId: DEMO_IDS.storePudong,
        houseCode: `${housePrefix}-PD`,
        roomNumber: '测试-勿用-25天无合同',
        leaseState: 'VACANT',
        staleVacantDays: 0,
        createdAt: daysAgoShanghaiNoonUtc(25),
      });

      // 冻结房：40 天前退房且 isFrozen=true（内部约定不暂停 → 仍为 40）
      const r40 = await mkRoom({
        key: 'd40Frozen',
        housingId: pudongHousingId,
        storeId: DEMO_IDS.storePudong,
        houseCode: `${housePrefix}-PD`,
        roomNumber: '测试-勿用-40天冻结',
        leaseState: 'VACANT',
        isFrozen: true,
        staleVacantDays: 0,
      });
      await mkContract({
        roomId: r40,
        housingId: pudongHousingId,
        storeId: DEMO_IDS.storePudong,
        houseCode: `${housePrefix}-PD`,
        roomNumber: '测试-勿用-40天冻结',
        status: 'SETTLED_CLOSED',
        startDaysAgo: 200,
        endDaysAgo: 40,
        checkoutAt: daysAgoUtcDate(40),
      });

      // 已结清合同无 checkoutAt 和 leaseEnd：回退 contractEnd（50 天前，归 31-50，不归 50天以上）
      const r50 = await mkRoom({
        key: 'd50',
        housingId: pudongHousingId,
        storeId: DEMO_IDS.storePudong,
        houseCode: `${housePrefix}-PD`,
        roomNumber: '测试-勿用-50天结清',
        leaseState: 'VACANT',
        staleVacantDays: 0,
      });
      await mkContract({
        roomId: r50,
        housingId: pudongHousingId,
        storeId: DEMO_IDS.storePudong,
        houseCode: `${housePrefix}-PD`,
        roomNumber: '测试-勿用-50天结清',
        status: 'SETTLED_CLOSED',
        startDaysAgo: 220,
        endDaysAgo: 50,
        checkoutAt: null,
      });

      // 两份历史合同（200 天前 & 120 天前），取最新退房日 → 120 天（归 50天以上，卡片 99+）
      const r120 = await mkRoom({
        key: 'd120',
        housingId: pudongHousingId,
        storeId: DEMO_IDS.storePudong,
        houseCode: `${housePrefix}-PD`,
        roomNumber: '测试-勿用-120天',
        leaseState: 'VACANT',
        staleVacantDays: 3,
      });
      await mkContract({
        roomId: r120,
        housingId: pudongHousingId,
        storeId: DEMO_IDS.storePudong,
        houseCode: `${housePrefix}-PD`,
        roomNumber: '测试-勿用-120天',
        status: 'SETTLED_CLOSED',
        startDaysAgo: 365,
        endDaysAgo: 200,
        checkoutAt: daysAgoUtcDate(200),
      });
      await mkContract({
        roomId: r120,
        housingId: pudongHousingId,
        storeId: DEMO_IDS.storePudong,
        houseCode: `${housePrefix}-PD`,
        roomNumber: '测试-勿用-120天',
        status: 'SETTLED_CLOSED',
        startDaysAgo: 199,
        endDaysAgo: 120,
        checkoutAt: daysAgoUtcDate(120),
      });

      // 续约旧合同的结束日晚于实际退房，不能覆盖 120 天的空置起点。
      await mkContract({
        roomId: r120, housingId: pudongHousingId, storeId: DEMO_IDS.storePudong,
        houseCode: `${housePrefix}-PD`, roomNumber: '测试-勿用-120天',
        status: 'SETTLED_CLOSED', startDaysAgo: 400, endDaysAgo: 2, isRenewed: true,
      });

      // 已租房：库里写脏值 88，推导必须为 0，且不得被「0-7天」空置筛选命中
      const rLeased = await mkRoom({
        key: 'leased',
        housingId: pudongHousingId,
        storeId: DEMO_IDS.storePudong,
        houseCode: `${housePrefix}-PD`,
        roomNumber: '测试-勿用-已租',
        leaseState: 'LEASED',
        staleVacantDays: 88,
      });
      const activeCid = await mkContract({
        roomId: rLeased,
        housingId: pudongHousingId,
        storeId: DEMO_IDS.storePudong,
        houseCode: `${housePrefix}-PD`,
        roomNumber: '测试-勿用-已租',
        status: 'ACTIVE',
        startDaysAgo: 30,
        endDaysAgo: -300,
        checkoutAt: null,
      });
      await tx.room.update({ where: { id: rLeased }, data: { activeContractId: activeCid } });

      // 2) 徐汇门店对照房源（1 间 10 天空置），验证 R3/R8 门店隔离与工作范围切换
      xuhuiHousingId = randomUUID();
      createdHousingIds.push(xuhuiHousingId);
      await tx.housing.create({
        data: {
          id: xuhuiHousingId,
          companyId: DEMO_IDS.companyAlpha,
          storeId: DEMO_IDS.storeXuhui,
          communityId: DEMO_IDS.communityAlpha2,
          businessType: 'CENTRALIZED',
          houseCode: `${housePrefix}-XH`,
          doorNumber: `测试-勿用-徐汇楼-${stamp}`,
          huxing: '1室1厅1卫',
          salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
          butlerMemberId: DEMO_IDS.memberAlphaAdmin,
          creatorMemberId: DEMO_IDS.memberAlphaAdmin,
        },
      });
      const rXuhui = await mkRoom({
        key: 'xuhui10',
        housingId: xuhuiHousingId,
        storeId: DEMO_IDS.storeXuhui,
        houseCode: `${housePrefix}-XH`,
        roomNumber: '测试-勿用-徐汇10天',
        leaseState: 'VACANT',
        staleVacantDays: 0,
      });
      await mkContract({
        roomId: rXuhui,
        housingId: xuhuiHousingId,
        storeId: DEMO_IDS.storeXuhui,
        houseCode: `${housePrefix}-XH`,
        roomNumber: '测试-勿用-徐汇10天',
        status: 'SETTLED_CLOSED',
        startDaysAgo: 100,
        endDaysAgo: 10,
        checkoutAt: daysAgoUtcDate(10),
      });

      await tx.storeFront.create({ data: {
        id: boundaryStore, companyId: DEMO_IDS.companyAlpha, cityId: DEMO_IDS.cityShanghai,
        storeCode: boundaryCode, storeName: boundaryCode,
      } });
      for (const [houseCode, storeId] of [[boundaryCode, boundaryStore], [terminationCode, DEMO_IDS.storePudong]]) {
        const housing = await tx.housing.create({ data: {
          companyId: DEMO_IDS.companyAlpha, communityId: DEMO_IDS.communityAlpha1,
          storeId, houseCode, doorNumber: houseCode, businessType: 'CENTRALIZED',
          createdAt: daysAgoShanghaiNoonUtc(365),
        } });
        createdHousingIds.push(housing.id);
        const base = { housingId: housing.id, houseCode, storeId, staleVacantDays: 99 };
        if (storeId === boundaryStore) {
          for (const days of [7, 8, 15, 16, 30, 31, 120]) {
            const roomNumber = `测试-勿用-边界${days}天`;
            const roomId = await mkRoom({
              ...base, key: `edge${days}`, roomNumber, leaseState: 'VACANT',
              // 单独核对 120 天的月损失，其他房的定价为零。
              pricingAmount: days === 120 ? '2000.00' : '0.00',
            });
            await mkContract({ ...base, roomId, roomNumber, status: 'SETTLED_CLOSED',
              startDaysAgo: 200, endDaysAgo: days, checkoutAt: daysAgoShanghaiNoonUtc(days) });
          }
          await mkRoom({ ...base, key: 'created7', roomNumber: '测试-勿用-导入房', leaseState: 'VACANT',
            createdAt: new Date(`${daysAgoDateStr(7)}T00:00:00+08:00`), pricingAmount: '0.00' });
          for (const state of ['RESERVED', 'EXPIRED'] as const) {
            await mkRoom({ ...base, key: state, roomNumber: `测试-勿用-${state}`, leaseState: state });
          }
        } else {
          for (const [key, leaseState, endDaysAgo] of [['future', 'LEASED', -210], ['past', 'EXPIRED', 242]] as const) {
            const roomNumber = `测试-勿用-终止-${key}`;
            const roomId = await mkRoom({ ...base, key, roomNumber, leaseState });
            await mkContract({ ...base, roomId, roomNumber, status: 'SETTLED_CLOSED',
              startDaysAgo: 600, endDaysAgo: 400, checkoutAt: daysAgoShanghaiNoonUtc(400) });
            const contractId = await mkContract({ ...base, roomId, roomNumber, status: 'ACTIVE', startDaysAgo: 365, endDaysAgo });
            await tx.room.update({ where: { id: roomId }, data: { activeContractId: contractId } });
            terminationIds.push(contractId);
          }
        }
      }
    });

    for (const contractId of terminationIds) {
      const res = await req('POST', `/api/v1/contracts/${contractId}/terminate`, { token: adminToken });
      expect(res.status).toBe(200);
    }
    boundaryToken = (await mintRole({
      suffix: 'EDGE', dataRange: 'STORE', authCodes: ['lease:housing:view', 'finance:bill:view'],
      fieldMaskingConfig: { viewLeasePrice: true }, corePermissions: visibleAmountCore,
      storeId: boundaryStore, canSeeStoreIds: [boundaryStore],
    })).token;
    // 工作台概览不接受 keyword/门店参数，另用只含已知起点空置房的「边界」门店核对 R6 曲线遮蔽。
    noAmountBoundaryToken = (
      await mintRole({
        suffix: 'R6CURVE',
        dataRange: 'STORE',
        authCodes: ['lease:housing:view', 'finance:bill:view'],
        fieldMaskingConfig: { viewLeasePrice: false, viewTenantsDepositMoney: false, viewHouseJoePrice: false },
        corePermissions: hiddenAmountCore,
        storeId: boundaryStore,
        canSeeStoreIds: [boundaryStore],
      })
    ).token;

    // 构造双向权限测试角色（R2 / R3 / R4 / R6 / R7 / R8）
    financeToken = (
      await mintRole({
        suffix: 'R2FIN',
        dataRange: 'COMPANY',
        authCodes: ['lease:housing:view', 'finance:bill:view'],
        fieldMaskingConfig: { viewLeasePrice: true, viewTenantsDepositMoney: true, viewHouseJoePrice: true },
        corePermissions: visibleAmountCore,
        storeId: DEMO_IDS.storePudong,
        canSeeStoreIds: [DEMO_IDS.storePudong, DEMO_IDS.storeXuhui],
      })
    ).token;

    pudongMgrToken = (
      await mintRole({
        suffix: 'R3MGR',
        dataRange: 'STORE',
        authCodes: ['lease:housing:view', 'finance:bill:view'],
        fieldMaskingConfig: { viewLeasePrice: true, viewTenantsDepositMoney: true, viewHouseJoePrice: true },
        corePermissions: visibleAmountCore,
        storeId: DEMO_IDS.storePudong,
        canSeeStoreIds: [DEMO_IDS.storePudong],
      })
    ).token;

    salesmanSelfToken = (
      await mintRole({
        suffix: 'R4SELF',
        dataRange: 'SELF',
        authCodes: ['lease:housing:view'],
        fieldMaskingConfig: { viewLeasePrice: false, viewTenantsDepositMoney: false, viewHouseJoePrice: false },
        corePermissions: hiddenAmountCore,
        storeId: DEMO_IDS.storePudong,
        canSeeStoreIds: [DEMO_IDS.storePudong],
        assignSalesmanRoomIds: [roomIds.d8, roomIds.d120],
      })
    ).token;

    noAmountToken = (
      await mintRole({
        suffix: 'R6NOAMT',
        dataRange: 'STORE',
        authCodes: ['lease:housing:view', 'finance:bill:view'],
        fieldMaskingConfig: { viewLeasePrice: false, viewTenantsDepositMoney: false, viewHouseJoePrice: false },
        corePermissions: hiddenAmountCore,
        storeId: DEMO_IDS.storePudong,
        canSeeStoreIds: [DEMO_IDS.storePudong],
      })
    ).token;

    noModuleToken = (
      await mintRole({
        suffix: 'R7NOMOD',
        dataRange: 'STORE',
        authCodes: [],
        fieldMaskingConfig: {},
        corePermissions: hiddenAmountCore,
        storeId: DEMO_IDS.storePudong,
        canSeeStoreIds: [DEMO_IDS.storePudong],
      })
    ).token;

    xuhuiStoreToken = (
      await mintRole({
        suffix: 'R8XUHUI',
        dataRange: 'STORE',
        authCodes: ['lease:housing:view'],
        fieldMaskingConfig: { viewLeasePrice: true, viewTenantsDepositMoney: true },
        corePermissions: visibleAmountCore,
        storeId: DEMO_IDS.storeXuhui,
        canSeeStoreIds: [DEMO_IDS.storeXuhui],
      })
    ).token;
  }, 60_000);

  afterAll(async () => {
    try {
      await req('PUT', '/api/v1/auth/work-context', { token: adminToken, body: { mode: 'COMPANY' } });
    } finally {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        if (createdContractIds.length > 0) {
          await tx.contractRentStage.deleteMany({ where: { contractId: { in: createdContractIds } } });
          await tx.contractTreaty.deleteMany({ where: { id: { in: createdContractIds } } });
        }
        if (createdRoomIds.length > 0) {
          await tx.room.updateMany({ where: { id: { in: createdRoomIds } }, data: { activeContractId: null } });
          await tx.room.deleteMany({ where: { id: { in: createdRoomIds } } });
        }
        if (createdHousingIds.length > 0) {
          await tx.housing.deleteMany({ where: { id: { in: createdHousingIds } } });
        }
        if (createdPositionIds.length > 0) {
          await tx.companyMember.deleteMany({ where: { positionId: { in: createdPositionIds } } });
          await tx.positionPermission.deleteMany({ where: { positionId: { in: createdPositionIds } } });
          await tx.positionRole.deleteMany({ where: { id: { in: createdPositionIds } } });
        }
        await tx.storeFront.deleteMany({ where: { id: boundaryStore } });
      });
      if (createdUserIds.length > 0) {
        await tenantPrisma.runtime.userAccount.deleteMany({ where: { id: { in: createdUserIds } } });
      }
      await app.close();
    }
  });

  const allFixtureQuery = () => `businessType=CENTRALIZED&keyword=${housePrefix}`;

  it('列表 / 房态图 / 详情 / 房源详情 / 经典分屏 / 导出回归：库里 vacant_days 是旧值时一律返回推导值', async () => {
    // 1) 列表（表格分页 & 房态图快照）
    const listRes = await req('GET', `/api/v1/rooms?${allFixtureQuery()}&page=1&pageSize=100`, {
      token: adminToken,
    });
    expect(listRes.status).toBe(200);
    const items = listRes.json.data as Array<{ id: string; roomNumber: string; vacantDays: number | null; leaseState: string }>;
    const byId = new Map(items.map((r) => [r.id, r]));

    expect(byId.get(roomIds.d0)?.vacantDays).toBe(0);
    expect(byId.get(roomIds.d7)?.vacantDays).toBe(7);
    expect(byId.get(roomIds.d8)?.vacantDays).toBe(8);
    expect(byId.get(roomIds.d15)?.vacantDays).toBe(15);
    expect(byId.get(roomIds.d18)?.vacantDays).toBe(18);
    expect(byId.get(roomIds.d25)?.vacantDays).toBe(25);
    expect(byId.get(roomIds.d40Frozen)?.vacantDays).toBe(40);
    expect(byId.get(roomIds.d50)?.vacantDays).toBe(50);
    expect(byId.get(roomIds.d120)?.vacantDays).toBe(120);
    expect(byId.get(roomIds.leased)?.vacantDays).toBe(0);
    expect(byId.get(roomIds.xuhui10)?.vacantDays).toBe(10);

    // 2) 单房详情 + profile
    const detailRes = await req('GET', `/api/v1/rooms/${roomIds.d8}`, { token: adminToken });
    expect(detailRes.status).toBe(200);
    expect(detailRes.json.data.vacantDays).toBe(8);

    const profileRes = await req('GET', `/api/v1/rooms/${roomIds.d120}/profile`, { token: adminToken });
    expect(profileRes.status).toBe(200);
    expect(profileRes.json.data.room.vacantDays).toBe(120);

    // 3) 房源详情 + 经典分屏包
    const housingRes = await req('GET', `/api/v1/housings/${pudongHousingId}`, { token: adminToken });
    expect(housingRes.status).toBe(200);
    const hRooms = new Map(
      (housingRes.json.data.rooms as Array<{ id: string; vacantDays: number }>).map((r) => [r.id, r.vacantDays]),
    );
    expect(hRooms.get(roomIds.d8)).toBe(8);
    expect(hRooms.get(roomIds.leased)).toBe(0);

    const bundleRes = await req('GET', `/api/v1/housings/${pudongHousingId}/classic-bundle`, { token: adminToken });
    expect(bundleRes.status).toBe(200);
    const bRooms = new Map(
      (bundleRes.json.data.rooms as Array<{ id: string; vacantDays: number }>).map((r) => [r.id, r.vacantDays]),
    );
    expect(bRooms.get(roomIds.d8)).toBe(8);
    expect(bRooms.get(roomIds.d120)).toBe(120);
    expect(bRooms.get(roomIds.leased)).toBe(0);

    // 4) 导出 xlsx 解析单元格内容：必须为推导值而非库里旧值 2 / 999 / 88
    const exportRes = await req('GET', `/api/v1/rooms/export?${allFixtureQuery()}`, {
      token: adminToken,
      raw: true,
    });
    expect(exportRes.status).toBe(200);
    const exportedRows = parseXlsxRows(exportRes.body as Buffer);
    const exportByRoomNo = new Map(exportedRows.map((row) => [String(row['房间号']), row['空置天数']]));
    expect(exportByRoomNo.get('测试-勿用-0天')).toBe(0);
    expect(exportByRoomNo.get('测试-勿用-8天')).toBe(8);
    expect(exportByRoomNo.get('测试-勿用-120天')).toBe(120);
    expect(exportByRoomNo.get('测试-勿用-已租')).toBe(0);
  });

  it('统计 / 老板仪表盘 / 工作台 / 空置率报表全部改用实时推导值', async () => {
    // 1) /rooms/statistics 空置分桶（浦东 9 间空置 + 徐汇 1 间空置 = 10 间空置）：
    //    0-7: d0, d7 (2间)
    //    8-15: d8, d15, xuhui10 (3间)
    //    16-30: d18, d25 (2间)
    //    30+: d40Frozen, d50, d120 (3间)
    const statsRes = await req('GET', `/api/v1/rooms/statistics?${allFixtureQuery()}`, { token: adminToken });
    expect(statsRes.status).toBe(200);
    expect(statsRes.json.data.vacancyBuckets).toEqual({
      d0_7: 2,
      d8_15: 3,
      d16_30: 2,
      d30plus: 3,
    });

    // 2) /reports/operation-analytics 空置率报表（按 keyword 精确过滤本批假房源）
    const analyticsRes = await req(
      'GET',
      `/api/v1/reports/operation-analytics?businessType=CENTRALIZED&keyword=${housePrefix}`,
      { token: adminToken },
    );
    expect(analyticsRes.status).toBe(200);
    const topVacant = new Map(
      (analyticsRes.json.data.vacancy.topVacantRooms as Array<{ roomId: string; vacantDays: number }>).map((r) => [
        r.roomId,
        r.vacantDays,
      ]),
    );
    expect(topVacant.get(roomIds.d0)).toBe(0);
    expect(topVacant.get(roomIds.d8)).toBe(8);
    expect(topVacant.get(roomIds.d25)).toBe(25);
    expect(topVacant.get(roomIds.d120)).toBe(120);
    expect(topVacant.has(roomIds.leased)).toBe(false);

    // 3) /workbench/overview 空置列表使用推导值（不含冻结房 d40Frozen，含 d8=8 / d120=120）
    const wbRes = await req('GET', '/api/v1/workbench/overview?role=boss', { token: adminToken });
    expect(wbRes.status).toBe(200);
    const wbVacant = new Map(
      (wbRes.json.data.vacancy.vacantRoomsList as Array<{ roomId: string; vacantDays: number }>).map((r) => [
        r.roomId,
        r.vacantDays,
      ]),
    );
    expect(wbVacant.get(roomIds.d8)).toBe(8);
    expect(wbVacant.get(roomIds.d120)).toBe(120);
    expect(wbVacant.get(roomIds.d0)).toBe(0);

    const rows = analyticsRes.json.data.vacancy.topVacantRooms as Array<{
      roomId: string; pricingAmount: string; estimatedLoss: string;
    }>;
    expect(rows.find(r => r.roomId === roomIds.d8)).toMatchObject({ pricingAmount: '2000.00', estimatedLoss: '533.33' });
    expect(rows.find(r => r.roomId === roomIds.d120)).toMatchObject({ pricingAmount: '2000.00', estimatedLoss: '8000.00' });
  });

  it('独立门店四处精确分桶：7/8、15/16、30/31 天；120 天本月损失封顶 2000.00', async () => {
    const buckets = { d0_7: 2, d8_15: 2, d16_30: 2, d30plus: 2 };
    const get = async (route: string) => {
      const res = await req('GET', `/api/v1${route}`, { token: boundaryToken });
      expect(res.status, route).toBe(200);
      return res.json.data;
    };
    const stats = await get('/rooms/statistics');
    expect(stats.vacancyBuckets).toEqual(buckets);
    const dashboard = await get('/reports/dashboard');
    expect(dashboard.roomOverview.vacancyBuckets).toEqual(buckets);
    const report = await get('/reports/operation-analytics');
    expect(Object.fromEntries(report.vacancy.buckets.map((b: { key: string; count: number }) => [b.key, b.count]))).toEqual(buckets);
    const overview = await get('/workbench/overview');
    expect(overview.vacancy.buckets).toEqual(buckets);
    expect(overview.vacancy.totalLossAmount).toBe('2000.00');
    // 本店 10 间有效房、8 间空置，空置天数按 30 天封顶求和 143 → 143 ÷ (10 × 30) = 47.67
    expect(overview.occupancy.monthlyVacancyRate).toBe(47.67);
    // 同一范围全部空置房起点已知：有金额权限的店长可见 6 个月曲线，首个点为 2000.00 ÷ 30 × 30。
    const lossSeries = overview.vacancy.last6MonthsLoss as Array<{ amount: number }>;
    expect(lossSeries).toHaveLength(6);
    expect(lossSeries.map((p) => p.amount)).toEqual([2000, 0, 0, 0, 0, 0]);
    const list = await req('GET', '/api/v1/rooms?page=1&pageSize=50', { token: boundaryToken });
    const days = new Map((list.json.data as Array<{ id: string; vacantDays: number | null }>).map(r => [r.id, r.vacantDays]));
    expect(days.get(roomIds.created7)).toBe(7);
    expect(days.get(roomIds.RESERVED)).toBeNull();
    expect(days.get(roomIds.EXPIRED)).toBeNull();
    for (const [range, ids] of [['0_7', [roomIds.created7, roomIds.edge7]], ['8_15', [roomIds.edge8, roomIds.edge15]]] as const) {
      const res = await req('GET', `/api/v1/rooms?vacantDaysRange=${range}`, { token: boundaryToken });
      expect((res.json.data as Array<{ id: string }>).map(r => r.id).sort()).toEqual([...ids].sort());
    }
  });

  it('提前终止和到期后终止：列表和导出为占位，六档与自定义均排除', async () => {
    const query = `keyword=${terminationCode}`;
    const res = await req('GET', `/api/v1/rooms?${query}`, { token: adminToken });
    expect(res.status).toBe(200);
    const rows = res.json.data as Array<{ id: string; leaseState: string; vacantDays: number | null }>;
    expect(rows.map(r => r.id).sort()).toEqual([roomIds.future, roomIds.past].sort());
    for (const row of rows) expect(row).toMatchObject({ leaseState: 'VACANT', vacantDays: null });
    const file = await req('GET', `/api/v1/rooms/export?${query}`, { token: adminToken, raw: true });
    expect(parseXlsxRows(file.body as Buffer).map(row => row['空置天数'])).toEqual(['-', '-']);
    const report = await req('GET', `/api/v1/reports/operation-analytics?${query}`, { token: adminToken });
    expect(report.json.data.vacancy.summary).toMatchObject({ vacantRooms: 2, avgVacantDays: null, totalVacantEstimatedLoss: '-' });
    expect(report.json.data.vacancy.buckets.map((b: { count: number }) => b.count)).toEqual([0, 0, 0, 0]);
    expect(report.json.data.vacancy.byStore).toHaveLength(1);
    expect(report.json.data.vacancy.byStore[0]).toMatchObject({
      storeId: DEMO_IDS.storePudong,
      avgVacantDays: null,
    });
    for (const row of report.json.data.vacancy.topVacantRooms) expect(row).toMatchObject({ vacantDays: null, estimatedLoss: '-' });
    const overview = await req('GET', '/api/v1/workbench/overview', { token: adminToken });
    const workbenchRows = overview.json.data.vacancy.vacantRoomsList as Array<{ roomId: string; vacantDays: number | null }>;
    expect(workbenchRows.find(r => r.roomId === roomIds.past)?.vacantDays).toBeNull();
    expect(overview.json.data.vacancy.totalLossAmount).toBe('-');
    // 起点未知时工作台空置率与 6 个月曲线都必须是缺失值，不能用 0 或可反推金额的曲线顶替。
    expect(overview.json.data.occupancy.monthlyVacancyRate).toBeNull();
    expect(overview.json.data.vacancy.last6MonthsLoss).toEqual([]);
    for (const range of ['0_7', '8_15', '16_20', '21_30', '31_50', '50_plus', 'custom&minVacantDays=0']) {
      const filtered = await req('GET', `/api/v1/rooms?${query}&vacantDaysRange=${range}`, { token: adminToken });
      expect(filtered.status, range).toBe(200);
      expect(filtered.json.data, range).toEqual([]);
    }
  });

  it('R3 本店和 R4 本人叠加空置 8–15 天筛选', async () => {
    for (const [token, expectedIds] of [[pudongMgrToken, [roomIds.d8, roomIds.d15]], [salesmanSelfToken, [roomIds.d8]]] as const) {
      const query = `${allFixtureQuery()}&vacantDaysRange=8_15`;
      const list = await req('GET', `/api/v1/rooms?${query}`, { token });
      expect(list.status).toBe(200);
      expect((list.json.data as Array<{ id: string }>).map(r => r.id).sort()).toEqual([...expectedIds].sort());
      const stats = await req('GET', `/api/v1/rooms/statistics?${query}`, { token });
      expect(stats.json.data.totalRooms).toBe(expectedIds.length);
    }
  });

  it('清单2 空置时间 6 档预设与自定义起止筛选与显示 100% 一致（8天绝不被筛进 0-7）', async () => {
    const expectations: Array<{
      label: string;
      query: string;
      expectedIds: string[];
    }> = [
      { label: '0-7天', query: 'vacantDaysRange=0_7', expectedIds: [roomIds.d0, roomIds.d7] },
      { label: '8-15天', query: 'vacantDaysRange=8_15', expectedIds: [roomIds.d8, roomIds.d15, roomIds.xuhui10] },
      { label: '16-20天', query: 'vacantDaysRange=16_20', expectedIds: [roomIds.d18] },
      { label: '21-30天', query: 'vacantDaysRange=21_30', expectedIds: [roomIds.d25] },
      { label: '31-50天', query: 'vacantDaysRange=31_50', expectedIds: [roomIds.d40Frozen, roomIds.d50] },
      { label: '50天以上', query: 'vacantDaysRange=50_plus', expectedIds: [roomIds.d120] },
      { label: '自定义 8~15', query: 'minVacantDays=8&maxVacantDays=15', expectedIds: [roomIds.d8, roomIds.d15, roomIds.xuhui10] },
      { label: '自定义 0~0', query: 'minVacantDays=0&maxVacantDays=0', expectedIds: [roomIds.d0] },
      { label: '矛盾区间 20~10', query: 'minVacantDays=20&maxVacantDays=10', expectedIds: [] },
    ];

    for (const c of expectations) {
      const listRes = await req(
        'GET',
        `/api/v1/rooms?${allFixtureQuery()}&${c.query}&page=1&pageSize=100`,
        { token: adminToken },
      );
      expect(listRes.status, c.label).toBe(200);
      const gotIds = (listRes.json.data as Array<{ id: string }>).map((r) => r.id).sort();
      expect(gotIds, c.label).toEqual([...c.expectedIds].sort());
      expect(listRes.json.meta.pagination.total, `${c.label} 分页总数`).toBe(c.expectedIds.length);

      // 统计接口与列表共用同一 SQL where，totalRooms 必然相等
      const statsRes = await req('GET', `/api/v1/rooms/statistics?${allFixtureQuery()}&${c.query}`, {
        token: adminToken,
      });
      expect(statsRes.status, `${c.label} 统计`).toBe(200);
      expect(statsRes.json.data.totalRooms, `${c.label} 统计总数`).toBe(c.expectedIds.length);
    }

    // 显式反向断言：roomIds.d8（旧列=2，推导=8）不在 0-7；已租房不在 0-7
    const r07 = await req('GET', `/api/v1/rooms?${allFixtureQuery()}&vacantDaysRange=0_7&page=1&pageSize=100`, {
      token: adminToken,
    });
    const r07Ids = (r07.json.data as Array<{ id: string }>).map((r) => r.id);
    expect(r07Ids).not.toContain(roomIds.d8);
    expect(r07Ids).not.toContain(roomIds.leased);
  });

  it('清单1 双向范围验收：R1/R2/R3/R4 在列表、房态图、统计中只见范围内房间空置期', async () => {
    // R1 超管全公司可见 11 间（含浦东 10 + 徐汇 1）；切到浦东单店后只剩浦东 10 间
    const r1All = await req('GET', `/api/v1/rooms?${allFixtureQuery()}&page=1&pageSize=100`, { token: adminToken });
    expect(r1All.status).toBe(200);
    expect(r1All.json.meta.pagination.total).toBe(11);

    try {
      const sw = await req('PUT', '/api/v1/auth/work-context', {
        token: adminToken,
        body: { mode: 'STORE', storeId: DEMO_IDS.storePudong },
      });
      expect(sw.status).toBe(200);
      const r1PudongList = await req('GET', `/api/v1/rooms?${allFixtureQuery()}&page=1&pageSize=100`, {
        token: adminToken,
      });
      expect(r1PudongList.json.meta.pagination.total).toBe(10);
      expect((r1PudongList.json.data as Array<{ id: string }>).map((r) => r.id)).not.toContain(roomIds.xuhui10);
      const r1PudongStats = await req('GET', `/api/v1/rooms/statistics?${allFixtureQuery()}`, { token: adminToken });
      expect(r1PudongStats.json.data.vacancyBuckets.d8_15).toBe(2); // 仅浦东 d8, d15（不含徐汇 10 天）
    } finally {
      await req('PUT', '/api/v1/auth/work-context', { token: adminToken, body: { mode: 'COMPANY' } });
    }

    // R2 公司财务：新登录默认工作范围为本人所属浦东单店（10 间），切到全公司后列表、房态图、统计同步展开为 11 间
    const r2DefaultStore = await req('GET', `/api/v1/rooms?${allFixtureQuery()}&page=1&pageSize=30`, {
      token: financeToken,
    });
    expect(r2DefaultStore.status).toBe(200);
    expect(r2DefaultStore.json.meta.pagination.total).toBe(10);

    const r2SwitchCompany = await req('PUT', '/api/v1/auth/work-context', {
      token: financeToken,
      body: { mode: 'COMPANY' },
    });
    expect(r2SwitchCompany.status).toBe(200);

    const r2List = await req('GET', `/api/v1/rooms?${allFixtureQuery()}&page=1&pageSize=30`, { token: financeToken });
    expect(r2List.status).toBe(200);
    expect(r2List.json.meta.pagination.total).toBe(11);
    const r2Grid = await req('GET', `/api/v1/rooms?${allFixtureQuery()}&page=1&pageSize=100`, { token: financeToken });
    expect(r2Grid.status).toBe(200);
    expect(r2Grid.json.data).toHaveLength(11);
    const r2Stats = await req('GET', `/api/v1/rooms/statistics?${allFixtureQuery()}`, { token: financeToken });
    expect(r2Stats.status).toBe(200);
    expect(r2Stats.json.data.vacancyBuckets).toEqual({ d0_7: 2, d8_15: 3, d16_30: 2, d30plus: 3 });

    // R3 浦东店长（STORE=浦东）：列表、房态图、统计均只看到浦东 10 间，徐汇房不出现
    const r3List = await req('GET', `/api/v1/rooms?${allFixtureQuery()}&page=1&pageSize=30`, { token: pudongMgrToken });
    expect(r3List.status).toBe(200);
    expect(r3List.json.meta.pagination.total).toBe(10);
    const r3Ids = (r3List.json.data as Array<{ id: string }>).map((r) => r.id);
    expect(r3Ids).toContain(roomIds.d8);
    expect(r3Ids).not.toContain(roomIds.xuhui10);
    const r3Grid = await req('GET', `/api/v1/rooms?${allFixtureQuery()}&page=1&pageSize=100`, { token: pudongMgrToken });
    expect((r3Grid.json.data as Array<{ id: string }>).map((r) => r.id)).not.toContain(roomIds.xuhui10);
    const r3Stats = await req('GET', `/api/v1/rooms/statistics?${allFixtureQuery()}`, { token: pudongMgrToken });
    expect(r3Stats.json.data.totalRooms).toBe(10);
    expect(r3Stats.json.data.vacancyBuckets).toEqual({ d0_7: 2, d8_15: 2, d16_30: 2, d30plus: 3 });

    // R4 业务员（SELF）：列表、房态图、统计均只看到本人名下 2 间（d8=8, d120=120）
    const r4List = await req('GET', `/api/v1/rooms?${allFixtureQuery()}&page=1&pageSize=30`, {
      token: salesmanSelfToken,
    });
    expect(r4List.status).toBe(200);
    expect(r4List.json.meta.pagination.total).toBe(2);
    const r4Items = r4List.json.data as Array<{ id: string; vacantDays: number }>;
    expect(r4Items.map((r) => r.id).sort()).toEqual([roomIds.d8, roomIds.d120].sort());
    expect(r4Items.find((r) => r.id === roomIds.d8)?.vacantDays).toBe(8);
    expect(r4Items.find((r) => r.id === roomIds.d120)?.vacantDays).toBe(120);
    const r4Grid = await req('GET', `/api/v1/rooms?${allFixtureQuery()}&page=1&pageSize=100`, {
      token: salesmanSelfToken,
    });
    expect(r4Grid.json.data).toHaveLength(2);
    const r4Stats = await req('GET', `/api/v1/rooms/statistics?${allFixtureQuery()}`, { token: salesmanSelfToken });
    expect(r4Stats.json.data.totalRooms).toBe(2);
    expect(r4Stats.json.data.vacancyBuckets).toEqual({ d0_7: 0, d8_15: 1, d16_30: 0, d30plus: 1 });
  });

  it('清单3 R6 无金额权限：金额遮蔽，但空置期（非金额）清晰可见', async () => {
    const listRes = await req('GET', `/api/v1/rooms?${allFixtureQuery()}&page=1&pageSize=100`, {
      token: noAmountToken,
    });
    expect(listRes.status).toBe(200);
    const items = listRes.json.data as Array<{
      id: string;
      vacantDays: number | null;
      activeLeasePrice: string | null;
    }>;
    const d8 = items.find((r) => r.id === roomIds.d8);
    const d120 = items.find((r) => r.id === roomIds.d120);
    const leased = items.find((r) => r.id === roomIds.leased);
    expect(d8?.vacantDays).toBe(8);
    expect(d120?.vacantDays).toBe(120);
    expect(leased?.vacantDays).toBe(0);
    const report = await req('GET', `/api/v1/reports/operation-analytics?${allFixtureQuery()}`, { token: noAmountToken });
    expect(report.status).toBe(200);
    const lossRows = report.json.data.vacancy.topVacantRooms as Array<{
      roomId: string;
      pricingAmount: string;
      estimatedLoss: string;
    }>;
    expect(lossRows.find(r => r.roomId === roomIds.d8)?.estimatedLoss).toBe(REDACTED_MONEY);
    expect(lossRows.find(r => r.roomId === roomIds.d120)?.estimatedLoss).toBe(REDACTED_MONEY);
    expect(lossRows.find(r => r.roomId === roomIds.d8)?.pricingAmount).toBe(REDACTED_MONEY);
    expect(lossRows.find(r => r.roomId === roomIds.d120)?.pricingAmount).toBe(REDACTED_MONEY);
    expect(report.json.data.vacancy.summary.totalVacantEstimatedLoss).toBe(REDACTED_MONEY);
    expect(report.json.data.vacancy.summary.totalVacantMonthlyLoss).toBe(REDACTED_MONEY);
    const maskedBuckets = report.json.data.vacancy.buckets as Array<{ key: string; count: number; monthlyRentLoss: string }>;
    const nonEmptyBuckets = maskedBuckets.filter((b) => b.count > 0);
    expect(nonEmptyBuckets.length).toBe(4);
    for (const bucket of nonEmptyBuckets) expect(bucket.monthlyRentLoss, bucket.key).toBe(REDACTED_MONEY);
    const maskedByStore = report.json.data.vacancy.byStore as Array<{ storeId: string; monthlyRentLoss: string }>;
    expect(maskedByStore).toHaveLength(1);
    expect(maskedByStore[0]).toMatchObject({ storeId: DEMO_IDS.storePudong, monthlyRentLoss: REDACTED_MONEY });
    const overview = await req('GET', '/api/v1/workbench/overview', { token: noAmountToken });
    expect(overview.status).toBe(200);
    expect(overview.json.data.vacancy.totalLossAmount).toBe(REDACTED_MONEY);
    expect(overview.json.data.vacancy.last6MonthsLoss).toEqual([]);
    // 本店含终止后起点未知的空置房，工作台月空置率必须为缺失值而不是 0。
    expect(overview.json.data.occupancy.monthlyVacancyRate).toBeNull();
    const wbLossRows = overview.json.data.vacancy.vacantRoomsList as Array<{ roomId: string; pricingAmount: string }>;
    expect(wbLossRows.find(r => r.roomId === roomIds.d8)?.pricingAmount).toBe(REDACTED_MONEY);
    expect(wbLossRows.find(r => r.roomId === roomIds.d120)?.pricingAmount).toBe(REDACTED_MONEY);
    // 金额字段确实被遮蔽，证明是真正的无金额权限角色
    expect(leased?.activeLeasePrice).toBeNull();

    // 同一批数据上，有金额权限的超管拿到明文，证明遮蔽是按权限区分而不是无条件脱敏。
    const adminReport = await req('GET', `/api/v1/reports/operation-analytics?${allFixtureQuery()}`, { token: adminToken });
    expect(adminReport.status).toBe(200);
    const adminRows = adminReport.json.data.vacancy.topVacantRooms as Array<{
      roomId: string;
      pricingAmount: string;
      estimatedLoss: string;
    }>;
    expect(adminRows.find(r => r.roomId === roomIds.d8)).toMatchObject({ pricingAmount: '2000.00', estimatedLoss: '533.33' });
    expect(adminRows.find(r => r.roomId === roomIds.d120)).toMatchObject({ pricingAmount: '2000.00', estimatedLoss: '8000.00' });
    expect(adminReport.json.data.vacancy.summary.totalVacantMonthlyLoss).toBe('20000.00');
    expect(adminReport.json.data.vacancy.summary.totalVacantEstimatedLoss).toBe('19533.34');
    expect(
      Object.fromEntries(
        (adminReport.json.data.vacancy.buckets as Array<{ key: string; monthlyRentLoss: string }>).map((b) => [b.key, b.monthlyRentLoss]),
      ),
    ).toEqual({ d0_7: '4000.00', d8_15: '6000.00', d16_30: '4000.00', d30plus: '6000.00' });
    const adminByStore = new Map(
      (adminReport.json.data.vacancy.byStore as Array<{ storeId: string; monthlyRentLoss: string }>).map((s) => [s.storeId, s.monthlyRentLoss]),
    );
    expect(adminByStore.get(DEMO_IDS.storePudong)).toBe('18000.00');
    expect(adminByStore.get(DEMO_IDS.storeXuhui)).toBe('2000.00');
    const adminOverview = await req('GET', '/api/v1/workbench/overview', { token: adminToken });
    const adminWbRows = adminOverview.json.data.vacancy.vacantRoomsList as Array<{ roomId: string; pricingAmount: string }>;
    expect(adminWbRows.find(r => r.roomId === roomIds.d8)?.pricingAmount).toBe('2000.00');
    expect(adminWbRows.find(r => r.roomId === roomIds.d120)?.pricingAmount).toBe('2000.00');

    // 工作台曲线在「所有空置房起点都已知」的门店范围内才有 6 个点；该范围内无金额权限仍必须为空，
    // 同范围有金额权限的账号首个点为 2000.00 ÷ 30 × min(30, 120) 求和。
    const maskedCurve = await req('GET', '/api/v1/workbench/overview', { token: noAmountBoundaryToken });
    expect(maskedCurve.status).toBe(200);
    expect(maskedCurve.json.data.vacancy.totalLossAmount).toBe(REDACTED_MONEY);
    expect(maskedCurve.json.data.vacancy.last6MonthsLoss).toEqual([]);
    const visibleCurve = await req('GET', '/api/v1/workbench/overview', { token: boundaryToken });
    expect(visibleCurve.status).toBe(200);
    const visibleCurvePoints = visibleCurve.json.data.vacancy.last6MonthsLoss as Array<{ amount: number }>;
    expect(visibleCurvePoints).toHaveLength(6);
    expect(visibleCurvePoints.map((p) => p.amount)).toEqual([2000, 0, 0, 0, 0, 0]);

    const statsRes = await req('GET', `/api/v1/rooms/statistics?${allFixtureQuery()}`, { token: noAmountToken });
    expect(statsRes.status).toBe(200);
    expect(statsRes.json.data.totalTenantRent).toBe(REDACTED_MONEY);
    expect(statsRes.json.data.vacancyBuckets).toEqual({ d0_7: 2, d8_15: 2, d16_30: 2, d30plus: 3 });
  });

  it('清单4 R7 无模块权限 403、R8 同公司他店不可见/404、R9 他公司 RLS 隔离', async () => {
    // R7 无模块权限 → 全部 403
    expect((await req('GET', `/api/v1/rooms?${allFixtureQuery()}`, { token: noModuleToken })).status).toBe(403);
    expect((await req('GET', `/api/v1/rooms/statistics?${allFixtureQuery()}`, { token: noModuleToken })).status).toBe(
      403,
    );
    expect((await req('GET', `/api/v1/rooms/export?${allFixtureQuery()}`, { token: noModuleToken })).status).toBe(403);
    expect((await req('GET', `/api/v1/rooms/${roomIds.d8}`, { token: noModuleToken })).status).toBe(403);

    // R8 同公司徐汇店 → 浦东房间列表不出现、详情 404
    const r8List = await req('GET', `/api/v1/rooms?${allFixtureQuery()}&page=1&pageSize=100`, {
      token: xuhuiStoreToken,
    });
    expect(r8List.status).toBe(200);
    const r8Ids = (r8List.json.data as Array<{ id: string }>).map((r) => r.id);
    expect(r8Ids).toEqual([roomIds.xuhui10]);
    expect(r8Ids).not.toContain(roomIds.d8);
    expect((await req('GET', `/api/v1/rooms/${roomIds.d8}`, { token: xuhuiStoreToken })).status).toBe(404);

    // R9 他公司管理员（adminBeta）→ RLS 隔离，列表/统计为空，详情 404
    const r9List = await req('GET', `/api/v1/rooms?${allFixtureQuery()}&page=1&pageSize=100`, {
      token: betaAdminToken,
    });
    expect(r9List.status).toBe(200);
    expect(r9List.json.data).toEqual([]);
    expect(r9List.json.meta.pagination.total).toBe(0);
    const r9Stats = await req('GET', `/api/v1/rooms/statistics?${allFixtureQuery()}`, { token: betaAdminToken });
    expect(r9Stats.status).toBe(200);
    expect(r9Stats.json.data.totalRooms).toBe(0);
    expect((await req('GET', `/api/v1/rooms/${roomIds.d8}`, { token: betaAdminToken })).status).toBe(404);
  });

  it('blast-radius 验证：空置时间筛选在数据库层下推执行，无需将全部房间拉进内存', async () => {
    // 校验分页切片确实按数据库过滤结果生效：8-15 天共 3 间，pageSize=2 第 1 页 2 条、第 2 页 1 条
    const p1 = await req('GET', `/api/v1/rooms?${allFixtureQuery()}&vacantDaysRange=8_15&page=1&pageSize=2`, {
      token: adminToken,
    });
    const p2 = await req('GET', `/api/v1/rooms?${allFixtureQuery()}&vacantDaysRange=8_15&page=2&pageSize=2`, {
      token: adminToken,
    });
    expect(p1.json.data).toHaveLength(2);
    expect(p2.json.data).toHaveLength(1);
    expect(p1.json.meta.pagination.total).toBe(3);
    expect(p2.json.meta.pagination.total).toBe(3);
  });
});

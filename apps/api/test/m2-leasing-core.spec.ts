import 'reflect-metadata';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import * as XLSX from 'xlsx';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { UpdateHousingLandlordSchema, UpdateTenantSchema } from '@mengine/contracts';
import { hashPassword, toMoneyStr } from '@mengine/domain-rules';
import { Prisma, type BusinessRuleConfig, type PrismaClient } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

describe('M2 Backend Leasing Core (F1-F9 + M3 Sync)', () => {
  let app: NestFastifyApplication;
  let tenantPrisma: TenantPrismaService;
  let prisma: PrismaClient;
  let adminToken = '';
  let betaAdminToken = '';
  let agentToken = '';
  let financeToken = '';
  let financeUserId = '';
  let financeMemberId = '';
  let origContractGates: unknown = null;
  let origReservePolicy: BusinessRuleConfig | null | undefined;
  let origRentalWhole: unknown = null;
  let origCoreFieldsConfig: unknown = null;

  const createdHousingIds: string[] = [];
  const createdCommunityIds: string[] = [];
  const createdRoomIds: string[] = [];
  const createdContractIds: string[] = [];
  const createdReserveCustomerIds: string[] = [];
  const createdReserveHousingIds: string[] = [];
  const createdStoreIds: string[] = [];
  const createdGroupIds: string[] = [];
  const createdVerifyIds: string[] = [];
  const createdPatrolIds: string[] = [];
  const createdDecorateIds: string[] = [];
  const createdGoodsOrderIds: string[] = [];
  const createdAssetIds: string[] = [];
  const createdWorkOrderIds: string[] = [];
  const createdCheckoutReqIds: string[] = [];
  const createdApprovalIds: string[] = [];
  const createdMemberIds: string[] = [];
  const createdPositionIds: string[] = [];
  const createdUserIds: string[] = [];
  const reservePolicyScope = {
    companyId: DEMO_IDS.companyAlpha,
    scopeType: 'COMPANY',
    scopeId: DEMO_IDS.companyAlpha,
    ruleDomain: 'CRM_PROTECT',
    ruleKey: 'reserve_protect_policy',
  } as const;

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
    const json = text ? JSON.parse(text) : null;
    return { status: res.statusCode, json };
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(
      AppModule,
      new FastifyAdapter({ logger: false, bodyLimit: 20 * 1024 * 1024, maxParamLength: 2048 }),
      { logger: false },
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    tenantPrisma = app.get(TenantPrismaService);
    prisma = tenantPrisma.runtime;

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const gates = await tx.businessRuleConfig.findUnique({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: DEMO_IDS.companyAlpha,
            scopeType: 'COMPANY',
            scopeId: DEMO_IDS.companyAlpha,
            ruleDomain: 'AUDIT_GATE',
            ruleKey: 'contract_gates',
          },
        },
      });
      origContractGates = gates?.rulePayload ?? null;
      origReservePolicy = await tx.businessRuleConfig.findUnique({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: reservePolicyScope,
        },
      });
      const rentalWhole = await tx.businessRuleConfig.findUnique({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: DEMO_IDS.companyAlpha,
            scopeType: 'COMPANY',
            scopeId: DEMO_IDS.companyAlpha,
            ruleDomain: 'RENTAL_DEFAULT',
            ruleKey: 'rental_defaults:WHOLE',
          },
        },
      });
      origRentalWhole = rentalWhole?.rulePayload ?? null;
      const coreCfg = await tx.businessRuleConfig.findUnique({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: DEMO_IDS.companyAlpha,
            scopeType: 'COMPANY',
            scopeId: DEMO_IDS.companyAlpha,
            ruleDomain: 'CRM_PROTECT',
            ruleKey: 'RBAC_CORE_FIELDS_CONFIG',
          },
        },
      });
      origCoreFieldsConfig = coreCfg?.rulePayload ?? null;
    });

    const adminLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    expect(adminLogin.status).toBe(200);
    adminToken = adminLogin.json.data.tokens.accessToken;
    const companyScope = await req('PUT', '/api/v1/auth/work-context', {
      token: adminToken, body: { mode: 'COMPANY' },
    });
    expect(companyScope.status).toBe(200);

    const betaLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: 'DemoPass123!', companyId: DEMO_IDS.companyBeta },
    });
    expect(betaLogin.status).toBe(200);
    betaAdminToken = betaLogin.json.data.tokens.accessToken;

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const agentMember = await tx.companyMember.findFirst({
        where: { userId: DEMO_IDS.userAgent, companyId: DEMO_IDS.companyAlpha },
        select: { positionId: true },
      });
      expect(agentMember).toBeTruthy();
      const existing = await tx.positionPermission.findFirst({
        where: { positionId: agentMember!.positionId, authCode: 'focus_add_housing' },
      });
      if (!existing) {
        const catalog = await tx.platformPermissionCatalog.findFirst({
          where: { authCode: 'focus_add_housing' },
          select: { id: true },
        });
        expect(catalog).toBeTruthy();
        await tx.positionPermission.create({
          data: {
            companyId: DEMO_IDS.companyAlpha,
            positionId: agentMember!.positionId,
            permissionId: catalog!.id,
            authCode: 'focus_add_housing',
          },
        });
      }
    });

    const agentLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'agent@demo.local', password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    expect(agentLogin.status).toBe(200);
    agentToken = agentLogin.json.data.tokens.accessToken;

    // Create temporary Finance user + member in Company Alpha for RBAC negative test
    financeUserId = randomUUID();
    financeMemberId = randomUUID();
    const finAccount = `fin.m2.${Date.now()}@demo.local`;
    await prisma.userAccount.create({
      data: {
        id: financeUserId,
        username: finAccount,
        realName: 'M2测试财务专员',
        phoneEncrypted: 'enc-fin',
        phoneHash: `fin-hash-${financeUserId}`,
        phoneMasked: '139****0000',
        passwordHash: hashPassword('DemoPass123!'),
        status: 'ACTIVE',
      },
    });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: financeMemberId,
          companyId: DEMO_IDS.companyAlpha,
          userId: financeUserId,
          displayName: 'M2测试财务专员',
          userNumber: `M2FIN-${Date.now().toString().slice(-6)}`,
          departmentId: DEMO_IDS.deptAlphaFinance,
          storeId: DEMO_IDS.storePudong,
          positionId: DEMO_IDS.posAlphaFinance,
          employmentStatus: 'ACTIVE',
        },
      });
    });

    const finLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: finAccount, password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    expect(finLogin.status).toBe(200);
    financeToken = finLogin.json.data.tokens.accessToken;
  });

  async function restoreSnapshottedRules(): Promise<void> {
    if (!tenantPrisma) return;
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      if (origContractGates) {
        await tx.businessRuleConfig.updateMany({
          where: {
            companyId: DEMO_IDS.companyAlpha,
            ruleDomain: 'AUDIT_GATE',
            ruleKey: 'contract_gates',
          },
          data: { rulePayload: origContractGates as never },
        });
      }
      if (origReservePolicy === null) {
        // The demo seed can have no CRM policy row. Remove the row created by F9.
        await tx.businessRuleConfig.deleteMany({ where: reservePolicyScope });
      } else if (origReservePolicy) {
        await tx.businessRuleConfig.updateMany({
          where: reservePolicyScope,
          data: {
            rulePayload: origReservePolicy.rulePayload ?? Prisma.JsonNull,
            updatedById: origReservePolicy.updatedById,
            updatedAt: origReservePolicy.updatedAt,
          },
        });
      }
      if (origRentalWhole) {
        await tx.businessRuleConfig.updateMany({
          where: {
            companyId: DEMO_IDS.companyAlpha,
            scopeType: 'COMPANY',
            scopeId: DEMO_IDS.companyAlpha,
            ruleDomain: 'RENTAL_DEFAULT',
            ruleKey: 'rental_defaults:WHOLE',
          },
          data: { rulePayload: origRentalWhole as never },
        });
      } else {
        await tx.businessRuleConfig.deleteMany({
          where: {
            companyId: DEMO_IDS.companyAlpha,
            scopeType: 'COMPANY',
            scopeId: DEMO_IDS.companyAlpha,
            ruleDomain: 'RENTAL_DEFAULT',
            ruleKey: 'rental_defaults:WHOLE',
          },
        });
      }
      if (origCoreFieldsConfig) {
        await tx.businessRuleConfig.updateMany({
          where: {
            companyId: DEMO_IDS.companyAlpha,
            scopeType: 'COMPANY',
            scopeId: DEMO_IDS.companyAlpha,
            ruleDomain: 'CRM_PROTECT',
            ruleKey: 'RBAC_CORE_FIELDS_CONFIG',
          },
          data: { rulePayload: origCoreFieldsConfig as never },
        });
      } else {
        await tx.businessRuleConfig.deleteMany({
          where: {
            companyId: DEMO_IDS.companyAlpha,
            scopeType: 'COMPANY',
            scopeId: DEMO_IDS.companyAlpha,
            ruleDomain: 'CRM_PROTECT',
            ruleKey: 'RBAC_CORE_FIELDS_CONFIG',
          },
        });
      }
    });
  }

  it('新公司引导默认关闭四项审核，种子旧合同沿用版本 1', async () => {
    expect(origContractGates).toMatchObject({
      tenantsBefore: false, tenantsAfter: false, housingBefore: false, housingAfter: false,
    });
    const legacy = await req('GET', `/api/v1/contracts/${DEMO_IDS.contractAlphaTenant1}`, { token: adminToken });
    expect(legacy.status).toBe(200);
    expect(legacy.json.data).toMatchObject({ lifecycleVersion: 1, contractStatus: 'ACTIVE', tabStatus: '在租中' });
  });

  afterEach(async () => {
    await restoreSnapshottedRules();
  });

  afterAll(async () => {
    try {
      await restoreSnapshottedRules();
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        if (createdCheckoutReqIds.length > 0) {
          await tx.checkoutSubleaseRequest.deleteMany({ where: { id: { in: createdCheckoutReqIds } } });
        }
        if (createdApprovalIds.length > 0) {
          await tx.approvalInstance.deleteMany({ where: { id: { in: createdApprovalIds } } });
        }

        if (createdWorkOrderIds.length > 0) {
          await tx.repairWorkOrder.deleteMany({ where: { id: { in: createdWorkOrderIds } } });
        }
        if (createdGoodsOrderIds.length > 0) {
          await tx.goodsWorkOrder.deleteMany({ where: { id: { in: createdGoodsOrderIds } } });
        }
        if (createdDecorateIds.length > 0) {
          await tx.decorateReport.deleteMany({ where: { id: { in: createdDecorateIds } } });
        }
        if (createdAssetIds.length > 0) {
          await tx.propertyAsset.deleteMany({ where: { id: { in: createdAssetIds } } });
        }
        if (createdPatrolIds.length > 0) {
          await tx.patrolTask.deleteMany({ where: { id: { in: createdPatrolIds } } });
        }
        if (createdVerifyIds.length > 0) {
          await tx.propertyVerifyRecord.deleteMany({ where: { id: { in: createdVerifyIds } } });
        }
        if (createdReserveCustomerIds.length > 0) {
          await tx.reserveCustomer.deleteMany({ where: { id: { in: createdReserveCustomerIds } } });
        }
        if (createdReserveHousingIds.length > 0) {
          await tx.reserveHousing.deleteMany({ where: { id: { in: createdReserveHousingIds } } });
        }

        const allHousingIds = Array.from(new Set(createdHousingIds));
        const allRoomIds = Array.from(new Set(createdRoomIds));
        const allContractIds = Array.from(new Set(createdContractIds));

        const linkedBills = await tx.financeBill.findMany({
          where: {
            OR: [
              ...(allContractIds.length ? [{ contractId: { in: allContractIds } }] : []),
              ...(allHousingIds.length ? [{ housingId: { in: allHousingIds } }] : []),
              ...(allRoomIds.length ? [{ roomId: { in: allRoomIds } }] : []),
            ],
          },
          select: { id: true },
        });
        const billIds = linkedBills.map((b) => b.id);
        if (billIds.length > 0) {
          const allocs = await tx.financeFlowAllocation.findMany({
            where: { billId: { in: billIds } },
            select: { flowId: true },
          });
          const flowIds = Array.from(new Set(allocs.map((a) => a.flowId)));
          if (allocs.length > 0) {
            await tx.financeFlowAllocation.deleteMany({ where: { billId: { in: billIds } } });
          }
          if (flowIds.length > 0) {
            await tx.financeFlowRecord.deleteMany({ where: { id: { in: flowIds } } });
          }
          await tx.financeBillItem.deleteMany({ where: { billId: { in: billIds } } });
          await tx.financeBill.deleteMany({ where: { id: { in: billIds } } });
        }

        if (allRoomIds.length > 0) {
          await tx.room.updateMany({
            where: { id: { in: allRoomIds } },
            data: { activeContractId: null },
          });
        }
        if (allContractIds.length > 0) {
          await tx.lockPasswordAuth.deleteMany({ where: { contractId: { in: allContractIds } } });
          await tx.contractRentStage.deleteMany({ where: { contractId: { in: allContractIds } } });
          await tx.approvalInstance.deleteMany({
            where: { bizEntityType: 'ContractTreaty', bizEntityId: { in: allContractIds } },
          });
          await tx.contractTreaty.deleteMany({ where: { id: { in: allContractIds } } });
        }
        if (allHousingIds.length > 0) {
          const housingContracts = await tx.contractTreaty.findMany({
            where: { housingId: { in: allHousingIds } },
            select: { id: true },
          });
          const hcIds = housingContracts.map((c) => c.id);
          if (hcIds.length > 0) {
            await tx.contractRentStage.deleteMany({ where: { contractId: { in: hcIds } } });
            await tx.contractTreaty.deleteMany({ where: { id: { in: hcIds } } });
          }
          await tx.butlerAssignmentRecord.deleteMany({ where: { housingId: { in: allHousingIds } } });
        }
        if (allRoomIds.length > 0) {
          await tx.roomDeliveryAsset.deleteMany({ where: { roomId: { in: allRoomIds } } });
          await tx.approvalInstance.deleteMany({
            where: { bizEntityType: 'Room', bizEntityId: { in: allRoomIds } },
          });
          await tx.room.deleteMany({ where: { id: { in: allRoomIds } } });
        }
        if (allHousingIds.length > 0) {
          const txs = await tx.tenantQuotaTransaction.findMany({
            where: { bizRefType: 'Housing', bizRefId: { in: allHousingIds } },
            select: { ledgerId: true, delta: true },
          });
          const restoreByLedger = new Map<string, number>();
          for (const t of txs) {
            restoreByLedger.set(t.ledgerId, (restoreByLedger.get(t.ledgerId) ?? 0) + Math.abs(t.delta));
          }
          for (const [ledgerId, decCount] of restoreByLedger.entries()) {
            await tx.tenantQuotaLedger.update({
              where: { id: ledgerId },
              data: { usedAmount: { decrement: decCount } },
            });
          }
          await tx.room.deleteMany({ where: { housingId: { in: allHousingIds } } });
          await tx.housing.deleteMany({ where: { id: { in: allHousingIds } } });
          await tx.tenantQuotaTransaction.deleteMany({
            where: { bizRefType: 'Housing', bizRefId: { in: allHousingIds } },
          });
        }
        if (createdCommunityIds.length > 0) {
          await tx.propertyCommunity.deleteMany({ where: { id: { in: createdCommunityIds } } });
        }
        if (createdGroupIds.length > 0) {
          await tx.storeGroup.deleteMany({ where: { id: { in: createdGroupIds } } });
        }
        if (createdStoreIds.length > 0) {
          await tx.storeFront.deleteMany({ where: { id: { in: createdStoreIds } } });
        }
        if (financeMemberId) {
          await tx.companyMember.deleteMany({ where: { id: financeMemberId } });
        }
        if (createdMemberIds.length > 0) {
          await tx.companyMember.deleteMany({ where: { id: { in: createdMemberIds } } });
        }
        if (createdPositionIds.length > 0) {
          await tx.positionRole.deleteMany({ where: { id: { in: createdPositionIds } } });
        }
      });
      if (financeUserId) {
        await prisma.userAccount.deleteMany({ where: { id: financeUserId } });
      }
      if (createdUserIds.length > 0) {
        await prisma.userAccount.deleteMany({ where: { id: { in: createdUserIds } } });
      }
    } finally {
      await app?.close();
    }
  });

  it('F1/F2 RBAC matrix: agentAlpha allowed on core endpoints, blocked 403 on restricted endpoints; finance blocked 403 on POST /housings', async () => {
    const finPostHousing = await req('POST', '/api/v1/housings', {
      token: financeToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        houseCode: `FIN-${Date.now()}`,
        doorNumber: '999',
        roomCount: 1,
        defaultPricingAmount: '3000.00',
      },
    });
    expect(finPostHousing.status).toBe(403);

    const agentPatchContract = await req('PATCH', `/api/v1/contracts/${DEMO_IDS.contractAlphaTenant1}`, {
      token: agentToken,
      body: { version: 1, remark: 'unauthorized' },
    });
    expect(agentPatchContract.status).toBe(403);

    const agentStaffHousing = await req('PATCH', `/api/v1/housings/${DEMO_IDS.housingAlphaWhole}/staff`, {
      token: agentToken,
      body: { salesmanMemberId: DEMO_IDS.memberAlphaAgent },
    });
    expect(agentStaffHousing.status).toBe(403);

    const agentStaffRoom = await req('PATCH', `/api/v1/rooms/${DEMO_IDS.roomAlphaWhole1}/staff`, {
      token: agentToken,
      body: { salesmanMemberId: DEMO_IDS.memberAlphaAgent },
    });
    expect(agentStaffRoom.status).toBe(403);

    const agentBatchSalesman = await req('POST', '/api/v1/housings/batch-salesman', {
      token: agentToken,
      body: {
        businessType: 'WHOLE',
        transferSide: 'BOTH',
        oldSalesmanMemberId: DEMO_IDS.memberAlphaAgent,
        newSalesmanMemberId: DEMO_IDS.memberAlphaMgr,
      },
    });
    expect(agentBatchSalesman.status).toBe(403);

    const agentTransferStore = await req('POST', '/api/v1/housings/transfer-store', {
      token: agentToken,
      body: {
        transferType: 1,
        businessType: 'WHOLE',
        beforeStoreId: DEMO_IDS.storePudong,
        afterStoreId: DEMO_IDS.storeXuhui,
      },
    });
    expect(agentTransferStore.status).toBe(403);

    const agentButlers = await req('GET', `/api/v1/butlers?housingId=${DEMO_IDS.housingAlphaWhole}`, {
      token: agentToken,
    });
    expect(agentButlers.status).toBe(403);

    const agentCrmBatch = await req('POST', '/api/v1/crm/reserve-customers/batch-salesman', {
      token: agentToken,
      body: {
        targetType: 'RESERVE_CUSTOMER',
        ids: [DEMO_IDS.memberAlphaAgent],
        newSalesmanMemberId: DEMO_IDS.memberAlphaMgr,
      },
    });
    expect(agentCrmBatch.status).toBe(403);
  });

  it('F6: Landlord registration, next-house-code, check-overlap, preview-bills, atomic ContractTreaty+FinanceBill & PERFECT lock/needRemakeBill', async () => {
    const defRes = await req('GET', '/api/v1/leasing/sets/default/WHOLE', { token: adminToken });
    expect(defRes.status).toBe(200);
    expect(defRes.json.data.businessType).toBe('WHOLE');

    const nextCodeRes = await req(
      'GET',
      `/api/v1/housings/next-house-code?storeId=${DEMO_IDS.storePudong}&businessType=WHOLE`,
      { token: adminToken },
    );
    expect(nextCodeRes.status).toBe(200);
    expect(nextCodeRes.json.data.nextHouseCode).toBeTruthy();

    const previewRes = await req('POST', '/api/v1/housings/preview-bills', {
      token: adminToken,
      body: {
        trustType: 'LEASED_FROM_LANDLORD',
        hostingStartTime: '2026-01-01',
        hostingEndTime: '2026-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
        freeRentType: 1,
        freeRentDay: 10,
      },
    });
    expect(previewRes.status).toBe(200);
    expect(previewRes.json.data.stages.length).toBeGreaterThanOrEqual(4);
    expect(Number(previewRes.json.data.totalPayable)).toBeGreaterThan(0);

    // Negative money rejected 400
    const negRes = await req('POST', '/api/v1/housings/preview-bills', {
      token: adminToken,
      body: {
        trustType: 'LEASED_FROM_LANDLORD',
        hostingStartTime: '2026-01-01',
        hostingEndTime: '2026-12-31',
        joePrice: '-100',
        paymentMethod: 1,
      },
    });
    expect(negRes.status).toBe(400);

    const houseCode = `M2-LD-${Date.now()}`;
    const createRes = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode,
        doorNumber: `M2-${Date.now().toString().slice(-4)}`,
        roomCount: 1,
        defaultPricingAmount: '4500.00',
        landlordNature: 'PERSONAL',
        landlordName: '张房东',
        landlordPhone: '13811112222',
        landlordIdCard: '310115198501011234',
        salesmanMemberId: DEMO_IDS.memberAlphaAgent,
        helperMemberId: DEMO_IDS.memberAlphaMgr,
        butlerMemberId: DEMO_IDS.memberAlphaAdmin,
        hostingStartTime: '2026-01-01',
        hostingEndTime: '2026-12-31',
        joePrice: '3200.00',
        depositMoney: '3200.00',
        paymentMethod: 3,
        extendType: 3,
        extendRepairAmount: '600.00',
        deliveryItems: [{ itemKey: 'WATER', itemLabel: '冷水表', readingValue: '12.5' }],
      },
    });
    expect(createRes.status).toBe(201);
    const housingId = createRes.json.data.id as string;
    createdHousingIds.push(housingId);
    for (const r of createRes.json.data.rooms) createdRoomIds.push(r.id);
    expect(createRes.json.data.landlordContractId).toBeTruthy();
    expect(createRes.json.data.billCount).toBeGreaterThanOrEqual(4);

    // Duplicate houseCode -> 409
    const dupRes = await req('POST', '/api/v1/housings', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        houseCode,
        doorNumber: 'DUP-01',
        roomCount: 1,
        defaultPricingAmount: '3000.00',
      },
    });
    expect(dupRes.status).toBe(409);

    // Landlord detail check
    const ldRes = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(ldRes.status).toBe(200);
    expect(ldRes.json.data.helperMemberId).toBe(DEMO_IDS.memberAlphaMgr);
    expect(ldRes.json.data.landlordContract.bills.length).toBeGreaterThanOrEqual(4);

    // PERFECT mode rejects modifying locked salesmanMemberId
    const perfReject = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        mode: 'PERFECT',
        version: createRes.json.data.version,
        salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
      },
    });
    expect(perfReject.status).toBe(400);

    // UPDATE mode with needRemakeBill regenerates unpaid bills
    const updRes = await req('PATCH', `/api/v1/housings/${housingId}`, {
      token: adminToken,
      body: {
        mode: 'UPDATE',
        version: createRes.json.data.version,
        joePrice: '3500.00',
        needRemakeBill: true,
      },
    });
    expect(updRes.status).toBe(200);
    expect(updRes.json.data.version).toBe(createRes.json.data.version + 1);

    // Classic bundle includes helper & performanceSummary
    const bundleRes = await req('GET', `/api/v1/housings/${housingId}/classic-bundle`, { token: adminToken });
    expect(bundleRes.status).toBe(200);
    expect(bundleRes.json.data.housing.helperMemberId).toBe(DEMO_IDS.memberAlphaMgr);
    expect(bundleRes.json.data.performanceSummary.takeoverCount).toBeGreaterThanOrEqual(1);
  });

  it('F3 regression: omitting butlerMemberId defaults to null without creating ButlerAssignmentRecord, and insertType=2 coverType=2 fills only unassigned housing', async () => {
    const ts = Date.now();
    const commRes = await req('POST', '/api/v1/properties/communities', {
      token: adminToken,
      body: {
        cityId: DEMO_IDS.cityShanghai,
        areaName: '浦东',
        communityName: `M2管家默认测试小区-${ts}`,
        address: `张江测试路${ts % 1000}号`,
      },
    });
    expect(commRes.status).toBe(201);
    const commId = commRes.json.data.id as string;
    createdCommunityIds.push(commId);

    // 1. Register h1 omitting butlerMemberId (salesmanMemberId omitted -> defaults to tenant.memberId)
    const h1Reg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: commId,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `M2-NB1-${ts}`,
        doorNumber: `NB1-${ts.toString().slice(-4)}`,
        roomCount: 1,
        defaultPricingAmount: '3800.00',
        landlordNature: 'PERSONAL',
        landlordName: '无管家测试房东1',
        landlordPhone: '13822221111',
        hostingStartTime: '2026-01-01',
        hostingEndTime: '2026-12-31',
        joePrice: '2800.00',
        depositMoney: '2800.00',
        paymentMethod: 3,
      },
    });
    expect(h1Reg.status).toBe(201);
    const h1Id = h1Reg.json.data.id as string;
    const h1RoomId = h1Reg.json.data.rooms[0].id as string;
    const h1ContractId = h1Reg.json.data.landlordContractId as string;
    createdHousingIds.push(h1Id);
    createdRoomIds.push(h1RoomId);
    if (h1ContractId) createdContractIds.push(h1ContractId);

    const h1Detail = await req('GET', `/api/v1/housings/${h1Id}`, { token: adminToken });
    expect(h1Detail.status).toBe(200);
    expect(h1Detail.json.data.butlerMemberId).toBeNull();
    expect(h1Detail.json.data.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAdmin);
    expect(h1Detail.json.data.rooms[0].butlerMemberId).toBeNull();

    const h1Landlord = await req('GET', `/api/v1/housings/${h1Id}/landlord-detail`, { token: adminToken });
    expect(h1Landlord.status).toBe(200);
    expect(h1Landlord.json.data.butlerMemberId).toBeNull();
    expect(h1Landlord.json.data.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAdmin);

    const h1Contract = await req('GET', `/api/v1/contracts/${h1ContractId}`, { token: adminToken });
    expect(h1Contract.status).toBe(200);
    expect(h1Contract.json.data.housekeeperMemberId).toBeNull();

    const h1Records = await req('GET', `/api/v1/butlers/records?housingId=${h1Id}`, { token: adminToken });
    expect(h1Records.status).toBe(200);
    expect(h1Records.json.data.items.length).toBe(0);

    // 2. Adding a room to h1 omitting butlerMemberId keeps butlerMemberId=null
    const extraRoomRes = await req('POST', '/api/v1/rooms', {
      token: adminToken,
      body: {
        housingId: h1Id,
        roomNumber: '次卧',
        pricingAmount: '2200.00',
      },
    });
    expect(extraRoomRes.status).toBe(201);
    createdRoomIds.push(extraRoomRes.json.data.id as string);
    expect(extraRoomRes.json.data.butlerMemberId).toBeNull();
    expect(extraRoomRes.json.data.roomButlerMemberId).toBeNull();
    expect(extraRoomRes.json.data.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAdmin);

    // 3. Assign butler to h1 (memberAlphaMgr), create h2 in same community without butler
    const assignH1 = await req('POST', '/api/v1/butlers', {
      token: adminToken,
      body: {
        targetScope: 'HOUSING',
        businessType: 'WHOLE',
        housingId: h1Id,
        butlerMemberId: DEMO_IDS.memberAlphaMgr,
        insertType: 1,
      },
    });
    expect(assignH1.status).toBe(200);

    const h2Create = await req('POST', '/api/v1/housings', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: commId,
        businessType: 'WHOLE',
        houseCode: `M2-NB2-${ts}`,
        doorNumber: `NB2-${ts.toString().slice(-4)}`,
        roomCount: 1,
        defaultPricingAmount: '3900.00',
      },
    });
    expect(h2Create.status).toBe(201);
    const h2Id = h2Create.json.data.id as string;
    const h2RoomId = h2Create.json.data.rooms[0].id as string;
    createdHousingIds.push(h2Id);
    createdRoomIds.push(h2RoomId);

    const h2DetailBefore = await req('GET', `/api/v1/housings/${h2Id}`, { token: adminToken });
    expect(h2DetailBefore.status).toBe(200);
    expect(h2DetailBefore.json.data.butlerMemberId).toBeNull();

    // 4. Community cascade from h2 without coverType returns next_step
    const nextStepRes = await req('POST', '/api/v1/butlers', {
      token: adminToken,
      body: {
        targetScope: 'HOUSING',
        businessType: 'WHOLE',
        housingId: h2Id,
        butlerMemberId: DEMO_IDS.memberAlphaAgent,
        insertType: 2,
      },
    });
    expect(nextStepRes.status).toBe(200);
    expect(nextStepRes.json.data.value).toBe('next_step');
    expect(nextStepRes.json.data.conflictCount).toBe(1);

    // 5. Community cascade with coverType=2 updates h2 only and preserves h1
    const cover2Res = await req('POST', '/api/v1/butlers', {
      token: adminToken,
      body: {
        targetScope: 'HOUSING',
        businessType: 'WHOLE',
        housingId: h2Id,
        butlerMemberId: DEMO_IDS.memberAlphaAgent,
        insertType: 2,
        coverType: 2,
      },
    });
    expect(cover2Res.status).toBe(200);
    expect(cover2Res.json.data.updatedCount).toBe(1);

    const h1DetailAfter = await req('GET', `/api/v1/housings/${h1Id}`, { token: adminToken });
    const h2DetailAfter = await req('GET', `/api/v1/housings/${h2Id}`, { token: adminToken });
    expect(h1DetailAfter.status).toBe(200);
    expect(h2DetailAfter.status).toBe(200);
    expect(h1DetailAfter.json.data.butlerMemberId).toBe(DEMO_IDS.memberAlphaMgr);
    expect(h2DetailAfter.json.data.butlerMemberId).toBe(DEMO_IDS.memberAlphaAgent);
    expect(h2DetailAfter.json.data.rooms[0].butlerMemberId).toBe(DEMO_IDS.memberAlphaAgent);
  });

  it('F1/F3/F4/F5: 5-way staffRole filter, Butler next_step conflict & cascade, Batch Salesman, Store Transfer & operational cascade', async () => {
    const hc = `M2-ST-${Date.now()}`;
    const createH = await req('POST', '/api/v1/housings', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'JOINT',
        houseCode: hc,
        doorNumber: `ST-${Date.now().toString().slice(-4)}`,
        roomCount: 2,
        defaultPricingAmount: '2200.00',
        salesmanMemberId: DEMO_IDS.memberAlphaAgent,
        helperMemberId: DEMO_IDS.memberAlphaMgr,
        butlerMemberId: DEMO_IDS.memberAlphaAdmin,
      },
    });
    expect(createH.status).toBe(201);
    const housingId = createH.json.data.id as string;
    const room1Id = createH.json.data.rooms[0].id as string;
    const room2Id = createH.json.data.rooms[1].id as string;
    createdHousingIds.push(housingId);
    createdRoomIds.push(room1Id, room2Id);

    // Assign room butler on room1
    const assignR1 = await req('POST', '/api/v1/butlers/room', {
      token: adminToken,
      body: {
        businessType: 'JOINT',
        roomId: room1Id,
        butlerMemberId: DEMO_IDS.memberAlphaMgr,
        insertType: 1,
      },
    });
    expect(assignR1.status).toBe(200);

    // Community cascade insertType=2 without coverType hits next_step conflict
    const nextStepRes = await req('POST', '/api/v1/butlers/room', {
      token: adminToken,
      body: {
        businessType: 'JOINT',
        roomId: room2Id,
        butlerMemberId: DEMO_IDS.memberAlphaAgent,
        insertType: 2,
      },
    });
    expect(nextStepRes.status).toBe(200);
    expect(nextStepRes.json.data.value).toBe('next_step');
    expect(nextStepRes.json.data.conflictCount).toBeGreaterThanOrEqual(1);

    // Community cascade insertType=2 with coverType=2 only fills unassigned room2, keeps room1
    const cover2Res = await req('POST', '/api/v1/butlers/room', {
      token: adminToken,
      body: {
        businessType: 'JOINT',
        roomId: room2Id,
        butlerMemberId: DEMO_IDS.memberAlphaAgent,
        insertType: 2,
        coverType: 2,
      },
    });
    expect(cover2Res.status).toBe(200);

    // Verify 5-way staffRole filter isolation
    const rButlerFilter = await req(
      'GET',
      `/api/v1/rooms?staffRole=roomButler&staffMemberId=${DEMO_IDS.memberAlphaMgr}&keyword=${encodeURIComponent(hc)}`,
      { token: adminToken },
    );
    expect(rButlerFilter.status).toBe(200);
    expect(rButlerFilter.json.data.some((r: { id: string }) => r.id === room1Id)).toBe(true);
    expect(rButlerFilter.json.data.some((r: { id: string }) => r.id === room2Id)).toBe(false);

    const helperFilter = await req(
      'GET',
      `/api/v1/rooms?staffRole=helper&staffMemberId=${DEMO_IDS.memberAlphaMgr}&keyword=${encodeURIComponent(hc)}`,
      { token: adminToken },
    );
    expect(helperFilter.status).toBe(200);
    expect(helperFilter.json.data.length).toBe(2);

    // Records & clear butler
    const recRes = await req('GET', `/api/v1/butlers/room/records?roomId=${room1Id}`, { token: adminToken });
    expect(recRes.status).toBe(200);
    expect(recRes.json.data.items.length).toBeGreaterThanOrEqual(1);

    const delButler = await req('DELETE', `/api/v1/butlers/room/${room1Id}`, { token: adminToken });
    expect(delButler.status).toBe(200);

    // Batch salesman transfer on this housing using canonical transferSide
    const batchSalesRes = await req('POST', '/api/v1/housings/batch-salesman', {
      token: adminToken,
      body: {
        businessType: 'JOINT',
        transferSide: 'BOTH',
        oldSalesmanMemberId: DEMO_IDS.memberAlphaAgent,
        newSalesmanMemberId: DEMO_IDS.memberAlphaMgr,
        housingIds: [housingId],
        roomIds: [room1Id, room2Id],
      },
    });
    expect(batchSalesRes.status).toBe(200);
    expect(batchSalesRes.json.data.updatedHousingCount).toBe(1);
    expect(batchSalesRes.json.data.updatedRoomCount).toBe(2);

    // Store transfer validation: store without houseCodePrefix -> 400 (10104)
    const noPrefixStoreId = randomUUID();
    createdStoreIds.push(noPrefixStoreId);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.storeFront.create({
        data: {
          id: noPrefixStoreId,
          companyId: DEMO_IDS.companyAlpha,
          cityId: DEMO_IDS.cityShanghai,
          storeCode: `NP-${Date.now().toString().slice(-5)}`,
          storeName: '无前缀测试门店',
          houseCodePrefix: null,
        },
      });
    });

    const badTransfer = await req('POST', '/api/v1/housings/transfer-store', {
      token: adminToken,
      body: {
        transferType: 1,
        businessType: 'JOINT',
        beforeStoreId: DEMO_IDS.storePudong,
        afterStoreId: noPrefixStoreId,
        housingIds: [housingId],
      },
    });
    expect(badTransfer.status).toBe(400);

    // Valid target store with houseCodePrefix + M3 operational cascade
    const okStoreId = randomUUID();
    const patrolId = randomUUID();
    const decorateId = randomUUID();
    const goodsId = randomUUID();
    const assetId = randomUUID();
    createdStoreIds.push(okStoreId);
    createdPatrolIds.push(patrolId);
    createdDecorateIds.push(decorateId);
    createdGoodsOrderIds.push(goodsId);
    createdAssetIds.push(assetId);

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.storeFront.create({
        data: {
          id: okStoreId,
          companyId: DEMO_IDS.companyAlpha,
          cityId: DEMO_IDS.cityShanghai,
          storeCode: `OK-${Date.now().toString().slice(-5)}`,
          storeName: '有前缀目标门店',
          houseCodePrefix: 'M2OK',
        },
      });
      await tx.patrolTask.create({
        data: {
          id: patrolId,
          companyId: DEMO_IDS.companyAlpha,
          taskNo: `PT-${Date.now().toString().slice(-6)}`,
          housingId,
          roomId: room1Id,
          roomAddress: '测试巡检地址',
          storeId: DEMO_IDS.storePudong,
          inspectorName: '巡检员',
          scheduledDate: new Date('2026-06-01T00:00:00Z'),
        },
      });
      await tx.decorateReport.create({
        data: {
          id: decorateId,
          companyId: DEMO_IDS.companyAlpha,
          reportNo: `DR-${Date.now().toString().slice(-6)}`,
          storeId: DEMO_IDS.storePudong,
          housingId,
          roomId: room1Id,
          roomAddress: '测试装修地址',
        },
      });
      await tx.propertyAsset.create({
        data: {
          id: assetId,
          companyId: DEMO_IDS.companyAlpha,
          assetCode: `AS-${Date.now().toString().slice(-6)}`,
          storeId: DEMO_IDS.storePudong,
          housingId,
          roomId: room1Id,
          assetName: '空调',
          categoryCode: 'APPLIANCE',
        },
      });
      await tx.goodsWorkOrder.create({
        data: {
          id: goodsId,
          companyId: DEMO_IDS.companyAlpha,
          orderNo: `GW-${Date.now().toString().slice(-6)}`,
          storeId: DEMO_IDS.storePudong,
          housingId,
          roomId: room1Id,
          roomAddress: '测试物品工单地址',
          operationType: 'ADD_ITEM',
          channelSource: 'INTERNAL',
          itemName: '书桌',
        },
      });
    });

    const transferRes = await req('POST', '/api/v1/housings/transfer-store', {
      token: adminToken,
      body: {
        transferType: 1,
        businessType: 'JOINT',
        beforeStoreId: DEMO_IDS.storePudong,
        afterStoreId: okStoreId,
        housingIds: [housingId],
      },
    });
    expect(transferRes.status).toBe(200);
    expect(transferRes.json.data.transferredHousingCount).toBe(1);

    // Check houseCode unchanged & operational records cascaded
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const h = await tx.housing.findUnique({ where: { id: housingId } });
      expect(h?.storeId).toBe(okStoreId);
      expect(h?.houseCode).toBe(hc);
      const pt = await tx.patrolTask.findUnique({ where: { id: patrolId } });
      expect(pt?.storeId).toBe(okStoreId);
      const dr = await tx.decorateReport.findUnique({ where: { id: decorateId } });
      expect(dr?.storeId).toBe(okStoreId);
      const pa = await tx.propertyAsset.findUnique({ where: { id: assetId } });
      expect(pa?.storeId).toBe(okStoreId);
      const gw = await tx.goodsWorkOrder.findUnique({ where: { id: goodsId } });
      expect(gw?.storeId).toBe(okStoreId);
    });
  });

  it('F6-PR6: 集中式「保存并结束」仅保存项目，不建房、不扣配额、无房东合同与应付账单', async () => {
    const quotaBefore = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const ledger = await tx.tenantQuotaLedger.findUnique({
        where: { companyId_quotaType: { companyId: DEMO_IDS.companyAlpha, quotaType: 'ROOM_COUNT' } },
      });
      return ledger?.usedAmount ?? 0;
    });

    const base = {
      storeId: DEMO_IDS.storePudong,
      communityId: DEMO_IDS.communityAlpha1,
      businessType: 'CENTRALIZED',
      landlordNature: 'PERSONAL',
      landlordPhone: '13800138088',
      insideAreaSqm: '128.50',
    };

    const selfCode = `M2-PRJ-SO-${Date.now()}`;
    const selfRes = await req('POST', '/api/v1/housings/register-project', {
      token: adminToken,
      body: { ...base, trustType: 'SELF_OWNED', houseCode: selfCode },
    });
    expect(selfRes.status).toBe(201);
    expect(selfRes.json.data.roomCount).toBe(0);
    expect(selfRes.json.data.rooms).toEqual([]);
    expect(selfRes.json.data.landlordContractId).toBeNull();
    expect(selfRes.json.data.billCount).toBe(0);
    createdHousingIds.push(selfRes.json.data.id as string);

    const selfDetail = await req('GET', `/api/v1/housings/${selfRes.json.data.id}`, { token: adminToken });
    expect(selfDetail.status).toBe(200);
    expect(selfDetail.json.data.rooms.length).toBe(0);
    expect(selfDetail.json.data.houseCode).toBe(selfCode);

    const leasedCode = `M2-PRJ-LL-${Date.now()}`;
    const leasedRes = await req('POST', '/api/v1/housings/register-project', {
      token: adminToken,
      body: {
        ...base,
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: leasedCode,
        hostingStartTime: '2026-06-01',
        hostingEndTime: '2027-05-31',
        joePrice: '2800.00',
        depositMoney: '2800.00',
        paymentMethod: 3,
      },
    });
    expect(leasedRes.status).toBe(201);
    expect(leasedRes.json.data.rooms).toEqual([]);
    expect(leasedRes.json.data.landlordContractId).toBeNull();
    expect(leasedRes.json.data.billCount).toBe(0);
    createdHousingIds.push(leasedRes.json.data.id as string);

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const contractCount = await tx.contractTreaty.count({
        where: { housingId: leasedRes.json.data.id as string, deletedAt: null },
      });
      expect(contractCount).toBe(0);
      const payableBills = await tx.financeBill.count({
        where: {
          housingId: leasedRes.json.data.id as string,
          deletedAt: null,
          tradeDirection: 'PAYABLE',
        },
      });
      expect(payableBills).toBe(0);
    });

    const quotaAfter = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const ledger = await tx.tenantQuotaLedger.findUnique({
        where: { companyId_quotaType: { companyId: DEMO_IDS.companyAlpha, quotaType: 'ROOM_COUNT' } },
      });
      return ledger?.usedAmount ?? 0;
    });
    expect(quotaAfter).toBe(quotaBefore);

    const landlordDetail = await req('GET', `/api/v1/housings/${selfRes.json.data.id}/landlord-detail`, {
      token: adminToken,
    });
    expect(landlordDetail.status).toBe(200);
    expect(landlordDetail.json.data.houseCode).toBe(selfCode);

    const leasedDetail = await req('GET', `/api/v1/housings/${leasedRes.json.data.id}/landlord-detail`, {
      token: adminToken,
    });
    expect(leasedDetail.status).toBe(200);
    expect(leasedDetail.json.data.incompleteCentralizedProject).toBe(true);
    expect(leasedDetail.json.data.landlordContract?.hostingStartTime).toBe('2026-06-01');
    expect(leasedDetail.json.data.landlordContract?.hostingEndTime).toBe('2027-05-31');
    expect(String(leasedDetail.json.data.landlordContract?.depositMoney)).toBe('2800.00');
  });

  it('F6-PR6b: 普通登记接口伪造 __projectSaveOnly 仍须建房并生成房东合同', async () => {
    const forgedCode = `M2-FORGE-${Date.now()}`;
    const forgedRes = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        __projectSaveOnly: true,
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: forgedCode,
        doorNumber: `${Date.now().toString().slice(-4)}室`,
        landlordNature: 'PERSONAL',
        landlordPhone: '13800138099',
        hostingStartTime: '2026-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
        rooms: [{ roomNumber: '整套', pricingAmount: '3000.00' }],
      },
    });
    expect(forgedRes.status).toBe(201);
    expect(forgedRes.json.data.roomCount).toBeGreaterThan(0);
    expect(forgedRes.json.data.landlordContractId).toBeTruthy();
    expect(forgedRes.json.data.billCount).toBeGreaterThan(0);
    createdHousingIds.push(forgedRes.json.data.id as string);
    const forgedRoomId = forgedRes.json.data.rooms?.[0]?.id as string | undefined;
    if (forgedRoomId) createdRoomIds.push(forgedRoomId);
  });

  it('F6-PR6c: 保存并结束 → 列表可见 → 继续登记 → 生成合同与账单（自持/租属他人）', async () => {
    const base = {
      storeId: DEMO_IDS.storePudong,
      communityId: DEMO_IDS.communityAlpha1,
      businessType: 'CENTRALIZED',
      landlordNature: 'PERSONAL',
      landlordPhone: '13800138077',
      insideAreaSqm: '99.00',
    };

    const selfCode = `M2-CONT-SO-${Date.now()}`;
    const selfProject = await req('POST', '/api/v1/housings/register-project', {
      token: adminToken,
      body: { ...base, trustType: 'SELF_OWNED', houseCode: selfCode },
    });
    expect(selfProject.status).toBe(201);
    const selfHousingId = selfProject.json.data.id as string;
    createdHousingIds.push(selfHousingId);

    const listAfterSelf = await req(
      'GET',
      `/api/v1/housings?businessType=CENTRALIZED&pageSize=50&storeId=${DEMO_IDS.storePudong}`,
      { token: adminToken },
    );
    expect(listAfterSelf.status).toBe(200);
    const listItems = listAfterSelf.json.data as Array<{ id: string; incompleteCentralizedProject?: boolean }>;
    expect(Array.isArray(listItems)).toBe(true);
    expect(listItems.some((h) => h.id === selfHousingId && h.incompleteCentralizedProject)).toBe(true);

    const completeSelf = await req('POST', `/api/v1/housings/${selfHousingId}/complete-centralized-registration`, {
      token: adminToken,
      body: {
        businessType: 'CENTRALIZED',
        trustType: 'SELF_OWNED',
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        houseCode: selfCode,
        roomTypes: [{ roomTypeName: '标间', pricingAmount: '2500.00', roomNumbers: [`9${Date.now().toString().slice(-3)}`] }],
      },
    });
    expect(completeSelf.status).toBe(201);
    expect(completeSelf.json.data.roomCount).toBe(1);
    createdRoomIds.push(completeSelf.json.data.rooms[0].id as string);

    const repeatSelf = await req('POST', `/api/v1/housings/${selfHousingId}/complete-centralized-registration`, {
      token: adminToken,
      body: {
        businessType: 'CENTRALIZED',
        trustType: 'SELF_OWNED',
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        houseCode: selfCode,
        roomTypes: [{ roomTypeName: '标间', pricingAmount: '2500.00', roomNumbers: [completeSelf.json.data.rooms[0].roomNumber] }],
      },
    });
    expect(repeatSelf.status).toBe(201);
    expect(repeatSelf.json.data.idempotent).toBe(true);

    const leasedCode = `M2-CONT-LL-${Date.now()}`;
    const leasedProject = await req('POST', '/api/v1/housings/register-project', {
      token: adminToken,
      body: {
        ...base,
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: leasedCode,
        hostingStartTime: '2026-03-01',
        hostingEndTime: '2027-02-28',
        joePrice: '2910.00',
        depositMoney: '3100.00',
        paymentMethod: 3,
      },
    });
    expect(leasedProject.status).toBe(201);
    const leasedHousingId = leasedProject.json.data.id as string;
    createdHousingIds.push(leasedHousingId);

    const leasedPreview = await req(
      'POST',
      `/api/v1/housings/${leasedHousingId}/complete-centralized-registration/preview`,
      {
        token: adminToken,
        body: {
          roomTypes: [{ roomTypeName: '大床房', pricingAmount: '3200.00', roomNumbers: ['808'] }],
        },
      },
    );
    expect(leasedPreview.status).toBe(200);
    expect(leasedPreview.json.data.stages?.length).toBeGreaterThan(0);
    expect(String(leasedPreview.json.data.totalDeposit)).toBe('3100.00');

    const agentContPreview = await req(
      'POST',
      `/api/v1/housings/${leasedHousingId}/complete-centralized-registration/preview`,
      {
        token: agentToken,
        body: {
          roomTypes: [{ roomTypeName: '大床房', pricingAmount: '3200.00', roomNumbers: ['808'] }],
        },
      },
    );
    expect(agentContPreview.status).toBe(200);
    expect(agentContPreview.json.data.totalRent).toBe('***');
    expect(agentContPreview.json.data.totalDeposit).toBe('***');
    expect(agentContPreview.json.data.totalPayable).toBe('***');
    for (const st of agentContPreview.json.data.stages) {
      expect(st.netPayableOrReceivable).toBe('***');
      expect(st.grossRent).toBe('***');
      expect(st.stageAmount).toBe('***');
    }
    expect(JSON.stringify(agentContPreview.json.data)).not.toContain('2910.00');
    expect(JSON.stringify(agentContPreview.json.data)).not.toContain('3100.00');

    const completeLeased = await req('POST', `/api/v1/housings/${leasedHousingId}/complete-centralized-registration`, {
      token: adminToken,
      body: {
        businessType: 'CENTRALIZED',
        trustType: 'LEASED_FROM_LANDLORD',
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        houseCode: leasedCode,
        roomTypes: [{ roomTypeName: '大床房', pricingAmount: '3200.00', roomNumbers: [`8${Date.now().toString().slice(-3)}`] }],
      },
    });
    expect(completeLeased.status).toBe(201);
    expect(completeLeased.json.data.landlordContractId).toBeTruthy();
    expect(completeLeased.json.data.billCount).toBeGreaterThan(0);
    createdRoomIds.push(completeLeased.json.data.rooms[0].id as string);

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const draft = await tx.housing.findUnique({ where: { id: leasedHousingId }, select: { projectRegistrationDraft: true } });
      const parsed = draft?.projectRegistrationDraft as Record<string, unknown> | null;
      expect(parsed?.incompleteProject).not.toBe(true);
      expect(parsed?.finalizedContractId).toBeTruthy();
      const contract = await tx.contractTreaty.findFirst({
        where: { housingId: leasedHousingId, deletedAt: null, rentType: 'LANDLORD_PAYABLE' },
      });
      expect(contract?.contractStart?.toISOString().slice(0, 10)).toBe('2026-03-01');
      expect(contract?.contractEnd?.toISOString().slice(0, 10)).toBe('2027-02-28');
      expect(toMoneyStr(contract!.rentPrice)).toBe('2910.00');
      expect(toMoneyStr(contract!.depositMoney)).toBe('3100.00');
      expect(contract?.paymentMethodCode).toBe('3');
      expect(contract?.counterpartyPhoneEncrypted).toBeTruthy();
    });
  });

  it('F6-PR6d: 继续登记跨店拒绝、多房间配额、并发幂等', async () => {
    const suffix = Date.now().toString().slice(-5);
    const xuhuiCode = `M2-XS-${suffix}`;
    const xuhuiProject = await req('POST', '/api/v1/housings/register-project', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storeXuhui,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'CENTRALIZED',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: xuhuiCode,
        landlordNature: 'PERSONAL',
        landlordPhone: '13800138222',
        hostingStartTime: '2026-07-01',
        hostingEndTime: '2027-06-30',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
      },
    });
    expect(xuhuiProject.status).toBe(201);
    const xuhuiHousingId = xuhuiProject.json.data.id as string;
    createdHousingIds.push(xuhuiHousingId);

    const agentCentList = await req('GET', '/api/v1/housings?businessType=CENTRALIZED&pageSize=200', {
      token: agentToken,
    });
    expect(agentCentList.status).toBe(200);
    const agentSeesXuhuiDraft = (agentCentList.json.data as Array<{ houseCode?: string }>).some(
      (row) => row.houseCode === xuhuiCode,
    );
    expect(agentSeesXuhuiDraft).toBe(false);

    const crossComplete = await req('POST', `/api/v1/housings/${xuhuiHousingId}/complete-centralized-registration`, {
      token: agentToken,
      body: {
        businessType: 'CENTRALIZED',
        trustType: 'LEASED_FROM_LANDLORD',
        storeId: DEMO_IDS.storeXuhui,
        communityId: DEMO_IDS.communityAlpha1,
        houseCode: xuhuiCode,
        roomTypes: [{ roomTypeName: '标间', pricingAmount: '2800.00', roomNumbers: [`X${suffix}-1`] }],
      },
    });
    const ghostComplete = await req(
      'POST',
      `/api/v1/housings/${randomUUID()}/complete-centralized-registration`,
      {
        token: agentToken,
        body: { roomTypes: [{ roomTypeName: '标间', pricingAmount: '2800.00', roomNumbers: ['G1'] }] },
      },
    );
    expect(crossComplete.status).toBe(404);
    expect(ghostComplete.status).toBe(404);
    expect(crossComplete.json.error?.message).toBe(ghostComplete.json.error?.message);

    const quotaBeforeRooms = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const ledger = await tx.tenantQuotaLedger.findUnique({
        where: { companyId_quotaType: { companyId: DEMO_IDS.companyAlpha, quotaType: 'ROOM_COUNT' } },
      });
      return ledger?.usedAmount ?? 0;
    });

    const multiCode = `M2-MR-${suffix}`;
    const multiProject = await req('POST', '/api/v1/housings/register-project', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'CENTRALIZED',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: multiCode,
        landlordNature: 'PERSONAL',
        landlordPhone: '13800138333',
        hostingStartTime: '2026-08-01',
        hostingEndTime: '2027-07-31',
        joePrice: '3100.00',
        depositMoney: '3100.00',
        paymentMethod: 3,
      },
    });
    expect(multiProject.status).toBe(201);
    const multiHousingId = multiProject.json.data.id as string;
    createdHousingIds.push(multiHousingId);

    const roomNums = [`M${suffix}-1`, `M${suffix}-2`, `M${suffix}-3`];
    const multiComplete = await req('POST', `/api/v1/housings/${multiHousingId}/complete-centralized-registration`, {
      token: adminToken,
      body: {
        businessType: 'CENTRALIZED',
        trustType: 'LEASED_FROM_LANDLORD',
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        houseCode: multiCode,
        roomTypes: [{ roomTypeName: '三人间', pricingAmount: '2900.00', roomNumbers: roomNums }],
      },
    });
    expect(multiComplete.status).toBe(201);
    expect(multiComplete.json.data.roomCount).toBe(3);
    expect(multiComplete.json.data.billCount).toBeGreaterThan(0);
    for (const r of multiComplete.json.data.rooms as Array<{ id: string }>) {
      createdRoomIds.push(r.id);
    }

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const roomCount = await tx.room.count({ where: { housingId: multiHousingId, deletedAt: null } });
      expect(roomCount).toBe(3);
      const contract = await tx.contractTreaty.findFirst({
        where: { housingId: multiHousingId, deletedAt: null, rentType: 'LANDLORD_PAYABLE' },
      });
      expect(contract).toBeTruthy();
      const billCount = await tx.financeBill.count({
        where: { housingId: multiHousingId, deletedAt: null, tradeDirection: 'PAYABLE' },
      });
      expect(billCount).toBe(multiComplete.json.data.billCount);
    });

    const quotaAfterRooms = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const ledger = await tx.tenantQuotaLedger.findUnique({
        where: { companyId_quotaType: { companyId: DEMO_IDS.companyAlpha, quotaType: 'ROOM_COUNT' } },
      });
      return ledger?.usedAmount ?? 0;
    });
    expect(quotaAfterRooms - quotaBeforeRooms).toBe(3);

    const concCode = `M2-CC-${suffix}`;
    const concProject = await req('POST', '/api/v1/housings/register-project', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'CENTRALIZED',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: concCode,
        landlordNature: 'PERSONAL',
        landlordPhone: '13800138444',
        hostingStartTime: '2026-09-01',
        hostingEndTime: '2027-08-31',
        joePrice: '3200.00',
        depositMoney: '3200.00',
        paymentMethod: 3,
      },
    });
    expect(concProject.status).toBe(201);
    const concHousingId = concProject.json.data.id as string;
    createdHousingIds.push(concHousingId);

    const concBody = {
      businessType: 'CENTRALIZED',
      trustType: 'LEASED_FROM_LANDLORD',
      storeId: DEMO_IDS.storePudong,
      communityId: DEMO_IDS.communityAlpha1,
      houseCode: concCode,
      roomTypes: [{ roomTypeName: '单间', pricingAmount: '2700.00', roomNumbers: [`C${suffix}`] }],
    };
    const [concA, concB] = await Promise.all([
      req('POST', `/api/v1/housings/${concHousingId}/complete-centralized-registration`, {
        token: adminToken,
        body: concBody,
      }),
      req('POST', `/api/v1/housings/${concHousingId}/complete-centralized-registration`, {
        token: adminToken,
        body: concBody,
      }),
    ]);
    expect(concA.status).toBe(201);
    expect(concB.status).toBe(201);
    const concStatuses = [concA.json.data, concB.json.data];
    const idempotentHits = concStatuses.filter((d) => d.idempotent === true).length;
    expect(idempotentHits).toBeGreaterThanOrEqual(1);
    const contractIds = new Set(
      concStatuses.map((d) => d.landlordContractId).filter((id: string | null) => Boolean(id)),
    );
    expect(contractIds.size).toBe(1);

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const contracts = await tx.contractTreaty.count({
        where: { housingId: concHousingId, deletedAt: null, rentType: 'LANDLORD_PAYABLE' },
      });
      expect(contracts).toBe(1);
      const rooms = await tx.room.count({ where: { housingId: concHousingId, deletedAt: null } });
      expect(rooms).toBe(1);
      const landlordContract = await tx.contractTreaty.findFirst({
        where: { housingId: concHousingId, deletedAt: null, rentType: 'LANDLORD_PAYABLE' },
      });
      const payableBills = await tx.financeBill.count({
        where: { contractId: landlordContract?.id, deletedAt: null, tradeDirection: 'PAYABLE' },
      });
      const stages = await tx.contractRentStage.count({
        where: { contractId: landlordContract?.id },
      });
      // 房东押金 > 0 时多一张独立押金单（规则 C）。
      expect(payableBills).toBe(5);
      expect(stages).toBe(4);
    });
    const concRoomId = (concA.json.data.rooms?.[0]?.id ?? concB.json.data.rooms?.[0]?.id) as string | undefined;
    if (concRoomId) createdRoomIds.push(concRoomId);
  });

  it('F6-PR6e: 继续登记忽略伪造项目字段、空房型与押金补洞', async () => {
    const suffix = Date.now().toString().slice(-5);
    const spoofCode = `M2-R5-LL-${suffix}`;
    const spoofProject = await req('POST', '/api/v1/housings/register-project', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'CENTRALIZED',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: spoofCode,
        landlordNature: 'PERSONAL',
        landlordPhone: '13800138555',
        hostingStartTime: '2026-04-01',
        hostingEndTime: '2027-03-31',
        joePrice: '2920.00',
        depositMoney: '3500.00',
        paymentMethod: 3,
      },
    });
    expect(spoofProject.status).toBe(201);
    const spoofId = spoofProject.json.data.id as string;
    createdHousingIds.push(spoofId);

    const forgedTrust = await req('POST', `/api/v1/housings/${spoofId}/complete-centralized-registration`, {
      token: adminToken,
      body: {
        trustType: 'SELF_OWNED',
        roomTypes: [{ roomTypeName: '房', pricingAmount: '2800.00', roomNumbers: [`T${suffix}`] }],
      },
    });
    expect(forgedTrust.status).toBe(201);
    expect(forgedTrust.json.data.landlordContractId).toBeTruthy();
  await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const room = await tx.room.findFirst({ where: { housingId: spoofId, deletedAt: null } });
      expect(room?.houseCode).toBe(spoofCode);
    });
    createdRoomIds.push(forgedTrust.json.data.rooms[0].id as string);

    const entAreaCode = `M2-R5-ENT-${suffix}`;
    const entProject = await req('POST', '/api/v1/housings/register-project', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'CENTRALIZED',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: entAreaCode,
        landlordNature: 'ENTERPRISE',
        landlordPhone: '13800138666',
        insideAreaSqm: '120.50',
        hostingStartTime: '2026-05-01',
        hostingEndTime: '2027-04-30',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
        enterpriseInfo: { companyName: 'M2测试企业', businessLicenseNo: '91310000M2TEST001' },
      },
    });
    expect(entProject.status).toBe(201);
    const entId = entProject.json.data.id as string;
    createdHousingIds.push(entId);

    const entMismatch = await req('POST', `/api/v1/housings/${entId}/complete-centralized-registration`, {
      token: adminToken,
      body: {
        landlordNature: 'PERSONAL',
        roomTypes: [{ roomTypeName: '标间', pricingAmount: '2900.00', roomNumbers: [`E${suffix}`] }],
      },
    });
    expect(entMismatch.status).toBe(400);

    const entComplete = await req('POST', `/api/v1/housings/${entId}/complete-centralized-registration`, {
      token: adminToken,
      body: {
        roomTypes: [{ roomTypeName: '标间', pricingAmount: '2900.00', roomNumbers: [`E${suffix}`] }],
      },
    });
    expect(entComplete.status).toBe(201);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const contract = await tx.contractTreaty.findFirst({
        where: { housingId: entId, deletedAt: null, rentType: 'LANDLORD_PAYABLE' },
      });
      const housing = await tx.housing.findUnique({ where: { id: entId } });
      expect(contract?.counterpartyNature).toBe('ENTERPRISE');
      expect(housing?.totalAreaSqm && toMoneyStr(housing.totalAreaSqm)).toBe('120.50');
    });
    createdRoomIds.push(entComplete.json.data.rooms[0].id as string);

    const depCode = `M2-R5-DEP-${suffix}`;
    const depProject = await req('POST', '/api/v1/housings/register-project', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'CENTRALIZED',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: depCode,
        landlordNature: 'PERSONAL',
        landlordPhone: '13800138777',
        hostingStartTime: '2026-06-01',
        hostingEndTime: '2027-05-31',
        joePrice: '3050.00',
        depositMoney: '3600.00',
        paymentMethod: 3,
      },
    });
    const depId = depProject.json.data.id as string;
    createdHousingIds.push(depId);
    const depComplete = await req('POST', `/api/v1/housings/${depId}/complete-centralized-registration`, {
      token: adminToken,
      body: {
        depositMoney: '',
        joePrice: '0.00',
        roomTypes: [{ roomTypeName: '房', pricingAmount: '2700.00', roomNumbers: [`D${suffix}`] }],
      },
    });
    expect(depComplete.status).toBe(201);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const contract = await tx.contractTreaty.findFirst({
        where: { housingId: depId, deletedAt: null, rentType: 'LANDLORD_PAYABLE' },
      });
      expect(toMoneyStr(contract!.depositMoney)).toBe('3600.00');
      expect(toMoneyStr(contract!.rentPrice)).toBe('3050.00');
    });
    createdRoomIds.push(depComplete.json.data.rooms[0].id as string);

    const badCode = `M2-R5-BAD-${suffix}`;
    const badProject = await req('POST', '/api/v1/housings/register-project', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'CENTRALIZED',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: badCode,
        landlordPhone: '13800138888',
        hostingStartTime: '2026-07-01',
        hostingEndTime: '2027-06-30',
        joePrice: '2900.00',
        depositMoney: '2900.00',
        paymentMethod: 3,
      },
    });
    const badId = badProject.json.data.id as string;
    createdHousingIds.push(badId);
    const badHouse = await req('POST', `/api/v1/housings/${badId}/complete-centralized-registration`, {
      token: adminToken,
      body: {
        houseCode: 'WRONG-CODE',
        roomTypes: [{ roomTypeName: '房', pricingAmount: '2700.00', roomNumbers: [`W${suffix}`] }],
      },
    });
    expect(badHouse.status).toBe(400);

    const emptyCode = `M2-R5-EMP-${suffix}`;
    const emptyProject = await req('POST', '/api/v1/housings/register-project', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'CENTRALIZED',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: emptyCode,
        landlordPhone: '13800138999',
        hostingStartTime: '2026-08-01',
        hostingEndTime: '2027-07-31',
        joePrice: '2900.00',
        depositMoney: '2900.00',
        paymentMethod: 3,
      },
    });
    const emptyId = emptyProject.json.data.id as string;
    createdHousingIds.push(emptyId);
    const emptyRt = await req('POST', `/api/v1/housings/${emptyId}/complete-centralized-registration`, {
      token: adminToken,
      body: { roomTypes: [] },
    });
    expect(emptyRt.status).toBe(400);
    const missingRt = await req('POST', `/api/v1/housings/${emptyId}/complete-centralized-registration`, {
      token: adminToken,
      body: {},
    });
    expect(missingRt.status).toBe(400);

    const roSuffix = Date.now().toString().slice(-5);
    const roCode = `M2-R5-RO-${roSuffix}`;
    const roProject = await req('POST', '/api/v1/housings/register-project', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storeXuhui,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'CENTRALIZED',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: roCode,
        landlordPhone: '13800139101',
        hostingStartTime: '2026-09-01',
        hostingEndTime: '2027-08-31',
        joePrice: '2880.00',
        depositMoney: '2880.00',
        paymentMethod: 3,
      },
    });
    expect(roProject.status).toBe(201);
    const roId = roProject.json.data.id as string;
    createdHousingIds.push(roId);

    const roGroupSlice = {
      landlordFields: {
        landlordName: true,
        landlordPhone: true,
        purchasePrice: true,
        houseDeposit: true,
        bankCardNo: true,
        startDate: true,
        expireDate: true,
      },
      tenantFields: {
        tenantName: true,
        tenantPhone: true,
        leasePrice: true,
        tenantDeposit: true,
        assistantName: true,
      },
      creatorSelfBypass: true,
      salesmanSelfBypass: true,
      butlerSelfBypass: true,
    };
    const roPosRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `M2-GRO-${roSuffix}`,
        roleName: `分组白名单只读岗-${roSuffix}`,
        dataRange: 'STORE',
        viewHousingDataMode: 1,
        authCodes: [
          'lease:housing:view',
          'lease:housing:write',
          'whole_look__housing_info',
          'contract:treaty:view',
          'focus_add_housing',
        ],
        fieldMaskingConfig: {},
        corePermissions: { WHOLE: roGroupSlice, JOINT: roGroupSlice, CENTRALIZED: roGroupSlice },
        visibleRangePolicy: {
          viewRefineDataMode: 1,
          primaryScopeMode: 'ALL',
          canSeeCityIds: [],
          canSeeStoreIds: [DEMO_IDS.storePudong],
          canSeeStoreGroupIds: [DEMO_IDS.groupXuhuiA],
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
    expect(roPosRes.status).toBe(201);
    const roPosId = roPosRes.json.data.id as string;
    createdPositionIds.push(roPosId);
    const roUserId = randomUUID();
    const roMemberId = randomUUID();
    createdUserIds.push(roUserId);
    createdMemberIds.push(roMemberId);
    const roAccount = `ro.group.${roSuffix}@demo.local`;
    const roPassword = `Ro-${randomBytes(12).toString('base64url')}!9`;
    await prisma.userAccount.create({
      data: {
        id: roUserId,
        username: roAccount,
        realName: '分组只读写拒',
        phoneEncrypted: 'enc-ro-group',
        phoneHash: `ro-group-hash-${roUserId}`,
        phoneMasked: '139****2200',
        passwordHash: hashPassword(roPassword),
        status: 'ACTIVE',
      },
    });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: roMemberId,
          companyId: DEMO_IDS.companyAlpha,
          userId: roUserId,
          displayName: '分组只读写拒',
          userNumber: `M2-GRO-${roSuffix}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: DEMO_IDS.storePudong,
          positionId: roPosId,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const roLogin = await req('POST', '/api/v1/auth/login', { body: { account: roAccount, password: roPassword } });
    expect(roLogin.status).toBe(200);
    const roToken = roLogin.json.data.tokens.accessToken as string;
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.housing.update({
        where: { id: roId },
        data: { salesmanMemberId: roMemberId },
      });
    });
    const roScope = await req('PUT', '/api/v1/auth/work-context', {
      token: roToken,
      body: { mode: 'STORE', storeId: DEMO_IDS.storeXuhui },
    });
    expect(roScope.status).toBe(200);
    const readOnlyWriteDenied = await req('POST', `/api/v1/housings/${roId}/complete-centralized-registration`, {
      token: roToken,
      body: { roomTypes: [{ roomTypeName: '房', pricingAmount: '2700.00', roomNumbers: [`R${roSuffix}`] }] },
    });
    expect(readOnlyWriteDenied.status).toBe(403);
    expect(readOnlyWriteDenied.json.error?.message).toContain('无权');
  });

  it('F6-PR6f: 能看价不能看押金时预览防反推；登记服务端重算分期且拒绝掩码 expendBillList', async () => {
    const suffix = Date.now().toString().slice(-6);
    const priceOnlySlice = {
      landlordFields: {
        landlordName: true,
        landlordPhone: true,
        purchasePrice: true,
        houseDeposit: false,
      },
      tenantFields: {
        tenantName: true,
        tenantPhone: true,
        leasePrice: true,
        tenantDeposit: true,
        assistantName: true,
      },
      creatorSelfBypass: true,
      salesmanSelfBypass: true,
      butlerSelfBypass: true,
    };
    const posRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `M2-PR6F-${suffix}`,
        roleName: `能价不能押-${suffix}`,
        dataRange: 'STORE',
        viewHousingDataMode: 1,
        authCodes: [
          'lease:housing:view',
          'lease:housing:write',
          'whole_look__housing_info',
          'focus_add_housing',
        ],
        fieldMaskingConfig: {
          viewHouseJoePrice: true,
          viewHouseDepositMoney: false,
        },
        corePermissions: { WHOLE: priceOnlySlice, JOINT: priceOnlySlice, CENTRALIZED: priceOnlySlice },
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
    expect(posRes.status).toBe(201);
    const posId = posRes.json.data.id as string;
    createdPositionIds.push(posId);
    const userId = randomUUID();
    const memberId = randomUUID();
    const account = `m2.pr6f.${suffix}@demo.local`;
    const password = `Px-${randomBytes(10).toString('base64url')}!8`;
    createdUserIds.push(userId);
    createdMemberIds.push(memberId);
    await prisma.userAccount.create({
      data: {
        id: userId,
        username: account,
        realName: '能价不能押测试员',
        phoneEncrypted: 'enc-pr6f',
        phoneHash: `pr6f-hash-${userId}`,
        phoneMasked: '139****6606',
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
          displayName: '能价不能押测试员',
          userNumber: `M2-PR6F-${suffix}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: DEMO_IDS.storePudong,
          positionId: posId,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const login = await req('POST', '/api/v1/auth/login', { body: { account, password, companyId: DEMO_IDS.companyAlpha } });
    expect(login.status).toBe(200);
    const restrictedToken = login.json.data.tokens.accessToken as string;

    const houseCode = `M2-PR6F-${suffix}`;
    const projectRes = await req('POST', '/api/v1/housings/register-project', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'CENTRALIZED',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode,
        landlordNature: 'PERSONAL',
        landlordPhone: '13800139666',
        hostingStartTime: '2026-05-01',
        hostingEndTime: '2027-04-30',
        joePrice: '3100.00',
        depositMoney: '4200.00',
        paymentMethod: 3,
      },
    });
    expect(projectRes.status).toBe(201);
    const projectId = projectRes.json.data.id as string;
    createdHousingIds.push(projectId);

    const previewRes = await req('POST', `/api/v1/housings/${projectId}/complete-centralized-registration/preview`, {
      token: restrictedToken,
      body: {
        roomTypes: [{ roomTypeName: '标间', pricingAmount: '3000.00', roomNumbers: [`F${suffix}`] }],
      },
    });
    expect(previewRes.status).toBe(200);
    const prev = previewRes.json.data as {
      stages: Array<{ payCount: number; grossRent: string; netPayableOrReceivable: string; depositAmount: string }>;
      totalPayable: string;
      totalDeposit: string;
    };
    const s0 = prev.stages[0];
    expect(s0).toBeTruthy();
    expect(s0.grossRent).not.toContain('*');
    expect(s0.depositAmount).toBe('***');
    expect(s0.netPayableOrReceivable).toBe('***');
    expect(prev.totalPayable).toBe('***');
    expect(prev.totalDeposit).toBe('***');
    const inferredDeposit = Number(s0.netPayableOrReceivable.replace(/[^\d.]/g, '') || NaN);
    expect(Number.isFinite(inferredDeposit)).toBe(false);
    expect(Number(s0.grossRent)).toBeGreaterThan(0);

    const forgedStage = {
      payCount: 1,
      startDate: '2026-05-01',
      endDate: '2026-07-31',
      dueDate: '2026-04-26',
      grossRent: '***',
      netPayableOrReceivable: '***',
      stageAmount: '***',
      depositAmount: '***',
    };
    const complete = await req('POST', `/api/v1/housings/${projectId}/complete-centralized-registration`, {
      token: restrictedToken,
      body: {
        roomTypes: [{ roomTypeName: '标间', pricingAmount: '3000.00', roomNumbers: [`F${suffix}`] }],
        expendBillList: [forgedStage],
      },
    });
    expect(complete.status).toBe(201);
    createdRoomIds.push(complete.json.data.rooms[0].id as string);
    createdContractIds.push(complete.json.data.landlordContractId as string);

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const contract = await tx.contractTreaty.findFirst({
        where: { housingId: projectId, deletedAt: null, rentType: 'LANDLORD_PAYABLE' },
        include: { financeBills: { where: { deletedAt: null } }, rentStages: true },
      });
      expect(contract).toBeTruthy();
      const cfgJson = JSON.stringify(contract!.irregularPayConfig ?? []);
      expect(cfgJson).not.toContain('***');
      expect(contract!.rentStages.length).toBeGreaterThan(0);
      const firstBill = contract!.financeBills.find((b) => b.billTerm === '第1期');
      const firstStage = contract!.rentStages.find((s) => s.payCount === 1);
      expect(firstBill).toBeTruthy();
      expect(firstStage).toBeTruthy();
      expect(toMoneyStr(firstStage!.stageAmount)).toBe('9300.00');
      expect(toMoneyStr(firstBill!.receivableAmount)).toBe('9300.00');
      expect(toMoneyStr(contract!.depositMoney)).toBe('4200.00');
    });

    const wholeCode = `M2-PR6F-W-${suffix}`;
    const regMaskedIrreg = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: wholeCode,
        doorNumber: `W-${suffix}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '不规则付款房东',
        landlordPhone: '13800139777',
        hostingStartTime: '2026-06-01',
        hostingEndTime: '2027-05-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: -1,
        irregularPayList: [
          {
            payCount: 1,
            startDate: '2026-06-01',
            endDate: '2026-08-31',
            dueDate: '2026-05-27',
            stageAmount: '***',
          },
        ],
      },
    });
    expect(regMaskedIrreg.status).toBe(400);

    const regWhole = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `${wholeCode}-2`,
        doorNumber: `W2-${suffix}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '伪造分期房东',
        landlordPhone: '13800139888',
        hostingStartTime: '2026-06-01',
        hostingEndTime: '2027-05-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 1,
        expendBillList: [{ payCount: 1, netPayableOrReceivable: '88888.88', stageAmount: '88888.88' }],
      },
    });
    expect(regWhole.status).toBe(201);
    const wholeId = regWhole.json.data.id as string;
    createdHousingIds.push(wholeId);
    createdRoomIds.push(regWhole.json.data.rooms[0].id as string);
    createdContractIds.push(regWhole.json.data.landlordContractId as string);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const contract = await tx.contractTreaty.findFirst({
        where: { housingId: wholeId, deletedAt: null, rentType: 'LANDLORD_PAYABLE' },
        include: { financeBills: { where: { deletedAt: null, billStatus: 'PENDING' } } },
      });
      const cfgJson = JSON.stringify(contract!.irregularPayConfig ?? []);
      expect(cfgJson).not.toContain('88888.88');
      const firstBill = contract!.financeBills.find((b) => b.billTerm === '第1期');
      expect(firstBill).toBeTruthy();
      expect(toMoneyStr(firstBill!.receivableAmount)).not.toBe('88888.88');
    });
  });

  it('F6-PR6g: 不规则付款 -1 落库原始条款、缺分期 400、集中式拒绝、修改重算', async () => {
    const suffix = Date.now().toString().slice(-6);
    const irregularStages = [
      {
        payCount: 1,
        startDate: '2026-06-01',
        endDate: '2026-08-31',
        dueDate: '2026-05-27',
        freeRentDays: 0,
        stageAmount: '9000.00',
      },
      {
        payCount: 2,
        startDate: '2026-09-01',
        endDate: '2027-05-31',
        dueDate: '2026-08-27',
        freeRentDays: 0,
        stageAmount: '27000.00',
      },
    ];

    const regMissing = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `M2-IR-MISS-${suffix}`,
        doorNumber: `IM-${suffix}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '缺分期房东',
        landlordPhone: '13800139101',
        hostingStartTime: '2026-06-01',
        hostingEndTime: '2027-05-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: -1,
      },
    });
    expect(regMissing.status).toBe(400);

    const centIrreg = await req('POST', '/api/v1/housings/register-project', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'CENTRALIZED',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `M2-IR-CEN-${suffix}`,
        landlordNature: 'PERSONAL',
        landlordPhone: '13800139102',
        hostingStartTime: '2026-06-01',
        hostingEndTime: '2027-05-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: -1,
        irregularPayList: irregularStages,
      },
    });
    expect(centIrreg.status).toBe(400);

    const regWhole = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `M2-IR-W-${suffix}`,
        doorNumber: `IW-${suffix}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '不规则房东',
        landlordPhone: '13800139103',
        hostingStartTime: '2026-06-01',
        hostingEndTime: '2027-05-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: -1,
        irregularPayList: irregularStages,
      },
    });
    expect(regWhole.status).toBe(201);
    const wholeId = regWhole.json.data.id as string;
    createdHousingIds.push(wholeId);
    createdRoomIds.push(regWhole.json.data.rooms[0].id as string);
    createdContractIds.push(regWhole.json.data.landlordContractId as string);

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const contract = await tx.contractTreaty.findFirst({
        where: { housingId: wholeId, deletedAt: null, rentType: 'LANDLORD_PAYABLE' },
        include: { financeBills: { where: { deletedAt: null, billStatus: 'PENDING' }, orderBy: { billTerm: 'asc' } } },
      });
      expect(contract).toBeTruthy();
      const cfg = contract!.irregularPayConfig as Array<{ payCount: number; stageAmount: string; startDate: string }>;
      expect(cfg).toHaveLength(2);
      expect(cfg[0].stageAmount).toBe('9000.00');
      expect(cfg[0].startDate).toBe('2026-06-01');
      expect(cfg[1].stageAmount).toBe('27000.00');
      const depositLines = contract!.financeBills.filter((b) => b.billTerm?.includes('押金'));
      expect(depositLines).toHaveLength(1);
      expect(toMoneyStr(depositLines[0]!.receivableAmount)).toBe('3000.00');
      const firstBill = contract!.financeBills.find((b) => b.billTerm === '第1期');
      expect(firstBill).toBeTruthy();
      expect(toMoneyStr(firstBill!.receivableAmount)).toBe('9000.00');
      const billsTotal = contract!.financeBills.reduce(
        (sum, b) => sum + Number(toMoneyStr(b.receivableAmount)),
        0,
      );
      expect(billsTotal).toBe(9000 + 27000 + 3000);
    });

    const detail = await req('GET', `/api/v1/housings/${wholeId}/landlord-detail`, { token: adminToken });
    expect(detail.status).toBe(200);

    const remake = await req('PUT', `/api/v1/housings/${wholeId}/landlord`, {
      token: adminToken,
      body: {
        version: detail.json.data.version,
        joePrice: '3100.00',
        needRemakeBill: true,
      },
    });
    expect(remake.status).toBe(200);

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const contract = await tx.contractTreaty.findFirst({
        where: { housingId: wholeId, deletedAt: null, rentType: 'LANDLORD_PAYABLE' },
        include: { financeBills: { where: { deletedAt: null, billStatus: 'PENDING' } } },
      });
      const cfg = contract!.irregularPayConfig as Array<{ stageAmount: string }>;
      expect(cfg[0]?.stageAmount).toBe('9000.00');
      const firstBill = contract!.financeBills.find((b) => b.billTerm === '第1期');
      expect(firstBill).toBeTruthy();
      expect(toMoneyStr(firstBill!.receivableAmount)).toBe('9000.00');
    });

    const regExpend = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `M2-IR-E-${suffix}`,
        doorNumber: `IE-${suffix}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: 'expendBillList约定',
        landlordPhone: '13800139104',
        hostingStartTime: '2026-07-01',
        hostingEndTime: '2028-06-30',
        joePrice: '3000.00',
        depositMoney: '2000.00',
        paymentMethod: -1,
        expendBillList: [
          {
            payCount: 1,
            startDate: '2026-07-01',
            endDate: '2027-06-30',
            dueDate: '2026-06-26',
            freeRentDays: 0,
            stageAmount: '36000.00',
          },
        ],
      },
    });
    expect(regExpend.status).toBe(400);
    const regExpendOk = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `M2-IR-E2-${suffix}`,
        doorNumber: `IE2-${suffix}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: 'expendBillList全覆盖',
        landlordPhone: '13800139105',
        hostingStartTime: '2026-07-01',
        hostingEndTime: '2028-06-30',
        joePrice: '3000.00',
        depositMoney: '2000.00',
        paymentMethod: -1,
        expendBillList: [
          {
            payCount: 1,
            startDate: '2026-07-01',
            endDate: '2027-06-30',
            dueDate: '2026-06-26',
            freeRentDays: 0,
            grossRentAmount: '36000.00',
            stageAmount: '34000.00',
          },
          {
            payCount: 2,
            startDate: '2027-07-01',
            endDate: '2028-06-30',
            dueDate: '2027-06-26',
            freeRentDays: 0,
            stageAmount: '36000.00',
          },
        ],
      },
    });
    expect(regExpendOk.status).toBe(201);
    createdHousingIds.push(regExpendOk.json.data.id as string);
    createdRoomIds.push(regExpendOk.json.data.rooms[0].id as string);
    createdContractIds.push(regExpendOk.json.data.landlordContractId as string);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const contract = await tx.contractTreaty.findFirst({
        where: { housingId: regExpendOk.json.data.id as string, deletedAt: null, rentType: 'LANDLORD_PAYABLE' },
        include: { financeBills: { where: { deletedAt: null, billStatus: 'PENDING' } } },
      });
      const cfg = contract!.irregularPayConfig as Array<{ grossRentAmount?: string; stageAmount: string }>;
      expect(cfg[0]?.stageAmount).toBe('36000.00');
      const firstBill = contract!.financeBills.find((b) => b.billTerm === '第1期');
      expect(toMoneyStr(firstBill!.receivableAmount)).toBe('36000.00');
    });
  });

  it('F7/F8: Room sign-precheck + AUDIT_GATE requirePropertyVerifyBeforeSign + Tenant Registration + Profile CENTRALIZED vs WHOLE gating', async () => {
    // Create a CENTRALIZED housing with 1 room and a WHOLE housing with 1 room
    const centRes = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'CENTRALIZED',
        trustType: 'SELF_OWNED',
        houseCode: `M2-JZ-${Date.now()}`,
        roomTypes: [{ roomTypeName: '阳光大床房', pricingAmount: '3600.00', roomNumbers: ['801'] }],
        landlordNature: 'PERSONAL',
      },
    });
    expect(centRes.status).toBe(201);
    expect(centRes.json.data.rooms[0]?.roomTypeName).toBe('阳光大床房');
    const centHousingId = centRes.json.data.id as string;
    const centRoomId = centRes.json.data.rooms[0].id as string;
    createdHousingIds.push(centHousingId);
    createdRoomIds.push(centRoomId);

    const centDetail = await req('GET', `/api/v1/housings/${centHousingId}`, { token: adminToken });
    expect(centDetail.status).toBe(200);
    expect(centDetail.json.data.rooms[0]?.roomTypeName).toBe('阳光大床房');

    const centBundle = await req('GET', `/api/v1/housings/${centHousingId}/classic-bundle`, { token: adminToken });
    expect(centBundle.status).toBe(200);
    expect(centBundle.json.data.rooms[0]?.roomTypeName).toBe('阳光大床房');

    const wholeRes = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'SELF_OWNED',
        houseCode: `M2-WH-${Date.now()}`,
        doorNumber: `WH-${Date.now().toString().slice(-4)}`,
        roomCount: 1,
        defaultPricingAmount: '4200.00',
        landlordNature: 'PERSONAL',
      },
    });
    expect(wholeRes.status).toBe(201);
    const wholeHousingId = wholeRes.json.data.id as string;
    const wholeRoomId = wholeRes.json.data.rooms[0].id as string;
    createdHousingIds.push(wholeHousingId);
    createdRoomIds.push(wholeRoomId);

    // F8-B3: CENTRALIZED includes goodsWorkOrders/decorateReports/assets; WHOLE omits them
    const centProf = await req('GET', `/api/v1/rooms/${centRoomId}/profile`, { token: adminToken });
    expect(centProf.status).toBe(200);
    expect(Array.isArray(centProf.json.data.goodsWorkOrders)).toBe(true);
    expect(Array.isArray(centProf.json.data.decorateReports)).toBe(true);
    expect(Array.isArray(centProf.json.data.assets)).toBe(true);
    expect(centProf.json.data.availableTabs).toContain('ITEM_CHANGES');

    const wholeProf = await req('GET', `/api/v1/rooms/${wholeRoomId}/profile`, { token: adminToken });
    expect(wholeProf.status).toBe(200);
    expect('goodsWorkOrders' in wholeProf.json.data).toBe(false);
    expect('decorateReports' in wholeProf.json.data).toBe(false);
    expect('assets' in wholeProf.json.data).toBe(false);
    expect(wholeProf.json.data.availableTabs).not.toContain('ITEM_CHANGES');

    // Enable AUDIT_GATE requirePropertyVerifyBeforeSign (preserving existing flags)
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const baseGate =
        origContractGates && typeof origContractGates === 'object'
          ? (origContractGates as Record<string, unknown>)
          : {};
      await tx.businessRuleConfig.upsert({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: DEMO_IDS.companyAlpha,
            scopeType: 'COMPANY',
            scopeId: DEMO_IDS.companyAlpha,
            ruleDomain: 'AUDIT_GATE',
            ruleKey: 'contract_gates',
          },
        },
        create: {
          companyId: DEMO_IDS.companyAlpha,
          scopeType: 'COMPANY',
          scopeId: DEMO_IDS.companyAlpha,
          ruleDomain: 'AUDIT_GATE',
          ruleKey: 'contract_gates',
          rulePayload: { ...baseGate, requirePropertyVerifyBeforeSign: true } as never,
        },
        update: {
          rulePayload: { ...baseGate, requirePropertyVerifyBeforeSign: true } as never,
        },
      });
    });

    const precheckBlocked = await req('GET', `/api/v1/rooms/${centRoomId}/sign-precheck`, { token: adminToken });
    expect(precheckBlocked.status).toBe(200);
    expect(precheckBlocked.json.data.canSign).toBe(false);
    expect(precheckBlocked.json.data).toMatchObject({
      recordedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    });

    const signBlocked = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: {
        roomId: centRoomId,
        housingId: centHousingId,
        businessType: 'CENTRALIZED',
        tenantNature: 'PERSONAL',
        name: '李租客',
        phone: '13922223333',
        identityType: 'ID_CARD',
        idCard: '310115199202021234',
        leaseStarttime: '2026-03-01',
        leaseEndtime: '2027-02-28',
        leasePrice: '3600.00',
        depositMoney: '3600.00',
        paymentMethod: 1,
      },
    });
    expect(signBlocked.status).toBe(409);

    // Add VERIFIED record and retry
    const verifyId = randomUUID();
    createdVerifyIds.push(verifyId);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.propertyVerifyRecord.create({
        data: {
          id: verifyId,
          companyId: DEMO_IDS.companyAlpha,
          verifyNo: `HY-${Date.now().toString().slice(-6)}`,
          roomId: centRoomId,
          houseCode: centRes.json.data.houseCode,
          roomAddress: '801',
          cityName: '上海',
          verifyChannel: 'SH_GOV',
          verifyStatus: 'VERIFIED',
          verifiedAt: new Date(),
          operatorName: '测试核验员',
        },
      });
    });

    // Register deposit with helperMemberId
    const depRes = await req('POST', `/api/v1/rooms/${centRoomId}/deposit`, {
      token: agentToken,
      body: {
        counterpartyName: '李租客',
        counterpartyPhone: '13922223333',
        depositAmount: '500.00',
        expectedMoveInDate: '2026-03-01',
        helperMemberId: DEMO_IDS.memberAlphaMgr,
      },
    });
    expect(depRes.status).toBe(200);
    expect(depRes.json.data.helperMemberId).toBe(DEMO_IDS.memberAlphaMgr);

    // Tenant contract registration succeeds after verify
    const signOk = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: {
        roomId: centRoomId,
        housingId: centHousingId,
        businessType: 'CENTRALIZED',
        tenantNature: 'PERSONAL',
        name: '李租客',
        phone: '13922223333',
        otherPhone: '13922224444',
        identityType: 'ID_CARD',
        idCard: '310115199202021234',
        idAddress: '上海市浦东新区张江路1号',
        salesmanMemberId: DEMO_IDS.memberAlphaAgent,
        helperMemberId: DEMO_IDS.memberAlphaMgr,
        leaseStarttime: '2026-03-01',
        leaseEndtime: '2027-02-28',
        leasePrice: '3600.00',
        depositMoney: '3600.00',
        paymentMethod: 1,
        beforePostpone: 'ADVANCE',
        advanceDay: 5,
      },
    });
    expect(signOk.status).toBe(201);
    const contractId = signOk.json.data.id as string;
    createdContractIds.push(contractId);
    expect(signOk.json.data.helperMemberId).toBe(DEMO_IDS.memberAlphaMgr);

    // Restore original gate immediately so no interference
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      if (origContractGates) {
        await tx.businessRuleConfig.updateMany({
          where: {
            companyId: DEMO_IDS.companyAlpha,
            ruleDomain: 'AUDIT_GATE',
            ruleKey: 'contract_gates',
          },
          data: { rulePayload: origContractGates as never },
        });
      }
    });

    // PUT /contracts/:id/tenant PERFECT locks rentPrice
    const perfectLock = await req('PUT', `/api/v1/contracts/${contractId}/tenant`, {
      token: adminToken,
      body: {
        mode: 'PERFECT',
        version: signOk.json.data.version,
        leasePrice: '4000.00',
      },
    });
    expect(perfectLock.status).toBe(400);
  });

  it('F9: CRM protect rules (preventDuplicatePhone + maxPrivateCustomersPerStaff) and batch-salesman', async () => {
    const existingMine = await req(
      'GET',
      '/api/v1/crm/reserve-customers?publicOrPrivate=2&onlyMine=true&pageSize=100',
      { token: adminToken },
    );
    expect(existingMine.status).toBe(200);
    const currentMineCount = existingMine.json.meta?.total ?? existingMine.json.data.length;

    const ruleRes = await req('PUT', '/api/v1/crm/protect-rules', {
      token: adminToken,
      body: {
        privateProtectDays: 15,
        autoReleasePublicDays: 30,
        maxPrivateCustomersPerStaff: currentMineCount + 1,
        reserveHousingRequireAudit: true,
        preventDuplicatePhone: true,
      },
    });
    expect(ruleRes.status).toBe(200);

    const uniquePhone = `137${Date.now().toString().slice(-8)}`;
    const c1 = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        clientSurname: '王',
        phone: uniquePhone,
        publicOrPrivate: 2,
      },
    });
    expect(c1.status).toBe(201);
    createdReserveCustomerIds.push(c1.json.data.id);

    // Duplicate phone blocked 409
    const cDup = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        clientSurname: '王重复',
        phone: uniquePhone,
        publicOrPrivate: 2,
      },
    });
    expect(cDup.status).toBe(409);

    // Pool limit blocked 409
    const cPool = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        clientSurname: '赵超限',
        phone: `136${Date.now().toString().slice(-8)}`,
        publicOrPrivate: 2,
      },
    });
    expect(cPool.status).toBe(409);

    // Batch salesman transfer for reserve-customers using BatchTransferCrmSalesmanSchema
    const batchCrm = await req('POST', '/api/v1/crm/reserve-customers/batch-salesman', {
      token: adminToken,
      body: {
        targetType: 'RESERVE_CUSTOMER',
        ids: [c1.json.data.id],
        newSalesmanMemberId: DEMO_IDS.memberAlphaAgent,
        newFollowerMemberId: DEMO_IDS.memberAlphaMgr,
      },
    });
    expect(batchCrm.status).toBe(200);
    expect(batchCrm.json.data.updatedCount).toBe(1);
    expect(batchCrm.json.data.newFollowerMemberId).toBe(DEMO_IDS.memberAlphaMgr);

    // TargetType mismatch -> 400; cross-tenant ID -> 404 NOT_FOUND
    const badTargetRes = await req('POST', '/api/v1/crm/reserve-customers/batch-salesman', {
      token: adminToken,
      body: {
        targetType: 'RESERVE_HOUSING',
        ids: [c1.json.data.id],
        newSalesmanMemberId: DEMO_IDS.memberAlphaMgr,
      },
    });
    expect(badTargetRes.status).toBe(400);

    const crossTenantCrm = await req('POST', '/api/v1/crm/reserve-customers/batch-salesman', {
      token: betaAdminToken,
      body: {
        targetType: 'RESERVE_CUSTOMER',
        ids: [c1.json.data.id],
        newSalesmanMemberId: DEMO_IDS.memberBetaAdmin,
      },
    });
    expect(crossTenantCrm.status).toBe(404);
  });

  it('F3/F4/F5/F6/F7 edge cases: enterprise validation, housing butler insertType=3, salesman-preview, transfer-store/preview, cohabitant/paymentMethod/alignLandlord & QFT bill preview', async () => {
    // 1. Enterprise landlord validation -> 400 when missing companyName/businessLicenseNo
    const badEnt = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'SELF_OWNED',
        houseCode: `M2-BADENT-${Date.now()}`,
        doorNumber: 'ENT-01',
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'ENTERPRISE',
      },
    });
    expect(badEnt.status).toBe(400);

    // 2. Create landlord-leased housing with hostingEndTime 2026-12-31
    const hc = `M2-EDGE-${Date.now()}`;
    const hRes = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: hc,
        doorNumber: `ED-${Date.now().toString().slice(-4)}`,
        roomCount: 1,
        defaultPricingAmount: '4000.00',
        landlordNature: 'PERSONAL',
        landlordName: '陈业主',
        landlordPhone: '13800009999',
        salesmanMemberId: DEMO_IDS.memberAlphaAgent,
        butlerMemberId: financeMemberId,
        hostingStartTime: '2026-01-01',
        hostingEndTime: '2026-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 1,
      },
    });
    expect(hRes.status).toBe(201);
    const housingId = hRes.json.data.id as string;
    const roomId = hRes.json.data.rooms[0].id as string;
    createdHousingIds.push(housingId);
    createdRoomIds.push(roomId);

    // Housing butler path alias & insertType=3 replace
    const hbGet = await req('GET', `/api/v1/butlers/housing/${housingId}`, { token: adminToken });
    expect(hbGet.status).toBe(200);
    expect(hbGet.json.data.butlerMemberId).toBe(financeMemberId);

    const hbReplace = await req('POST', '/api/v1/butlers', {
      token: adminToken,
      body: {
        targetScope: 'HOUSING',
        businessType: 'WHOLE',
        housingId,
        butlerMemberId: DEMO_IDS.memberAlphaMgr,
        previousButlerMemberId: financeMemberId,
        insertType: 3,
      },
    });
    expect(hbReplace.status).toBe(200);
    expect(hbReplace.json.data.updatedCount).toBeGreaterThanOrEqual(1);

    const hbClear = await req('DELETE', `/api/v1/butlers/${housingId}`, { token: adminToken });
    expect(hbClear.status).toBe(200);

    // Salesman preview & transfer-store preview
    const spRes = await req(
      'GET',
      `/api/v1/housings/salesman-preview?businessType=WHOLE&oldSalesmanMemberId=${DEMO_IDS.memberAlphaAgent}`,
      { token: adminToken },
    );
    expect(spRes.status).toBe(200);
    expect(spRes.json.data.housingCount).toBeGreaterThanOrEqual(1);

    const tsPrev = await req('POST', '/api/v1/housings/transfer-store/preview', {
      token: adminToken,
      body: {
        transferType: 2,
        businessType: 'WHOLE',
        beforeStoreId: DEMO_IDS.storePudong,
        afterStoreId: DEMO_IDS.storeXuhui,
      },
    });
    expect(tsPrev.status).toBe(400); // transferType=2 requires beforeGroupId

    // QFT tenant bill preview with beforePostpone=FIXED & giveDays & otherFees
    const tPrev = await req('POST', '/api/v1/contracts/preview-bills', {
      token: adminToken,
      body: {
        housingId,
        roomId,
        leaseStarttime: '2026-03-01',
        leaseEndtime: '2026-08-31',
        leasePrice: '4000.00',
        depositMoney: '4000.00',
        paymentMethod: 3,
        beforePostpone: 'FIXED',
        fixedDay: 15,
        giveDays: 5,
        otherFees: [{ costName: '物业费', costMethod: 1, costMoney: '100.00' }],
      },
    });
    expect(tPrev.status).toBe(200);
    expect(tPrev.json.data.stages.length).toBeGreaterThanOrEqual(2);
    expect(Number(tPrev.json.data.otherFeesTotal)).toBeGreaterThan(0);

    // Cohabitant moveTime < checkTime -> 400
    const badCohabit = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: {
        roomId,
        housingId,
        businessType: 'WHOLE',
        tenantNature: 'PERSONAL',
        name: '同住检验客',
        phone: '13955556666',
        leaseStarttime: '2026-03-01',
        leaseEndtime: '2026-09-01',
        leasePrice: '4000.00',
        depositMoney: '4000.00',
        paymentMethod: 1,
        cohabitants: [{ name: '室友', checkTime: '2026-04-01', moveTime: '2026-03-15' }],
      },
    });
    expect(badCohabit.status).toBe(400);

    // Payment method cycle > lease term -> 400
    const badFeeCycle = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: {
        roomId,
        housingId,
        businessType: 'WHOLE',
        tenantNature: 'PERSONAL',
        name: '周期检验客',
        phone: '13955557777',
        leaseStarttime: '2026-03-01',
        leaseEndtime: '2026-05-01',
        limitMonth: 2,
        leasePrice: '4000.00',
        depositMoney: '4000.00',
        paymentMethod: 1,
        otherFees: [{ costName: '年付服务费', costMethod: 15, costMoney: '1200.00' }],
      },
    });
    expect(badFeeCycle.status).toBe(400);

    // Exceeding landlord endDate without alignLandlord -> 400; with alignLandlord=true -> clamped to 2026-12-31
    const exceedLandlord = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: {
        roomId,
        housingId,
        businessType: 'WHOLE',
        tenantNature: 'PERSONAL',
        name: '超房东期客',
        phone: '13955558888',
        leaseStarttime: '2026-03-01',
        leaseEndtime: '2027-06-30',
        leasePrice: '4000.00',
        depositMoney: '4000.00',
        paymentMethod: 1,
        alignLandlord: false,
      },
    });
    expect(exceedLandlord.status).toBe(400);

    const alignedSign = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: {
        roomId,
        housingId,
        businessType: 'WHOLE',
        tenantNature: 'PERSONAL',
        name: '对齐房东期客',
        phone: '13955559999',
        leaseStarttime: '2026-03-01',
        leaseEndtime: '2027-06-30',
        leasePrice: '4000.00',
        depositMoney: '4000.00',
        paymentMethod: 1,
        alignLandlord: true,
      },
    });
    expect(alignedSign.status).toBe(201);
    createdContractIds.push(alignedSign.json.data.id);
    expect(alignedSign.json.data.contractEnd).toBe('2026-12-31');
  });

  it('alignLandlord bidirectional alignment regression: extends earlier leaseEndtime to hostingEndTime, updates limitYear/stages/previewBills, rejects hostingEndTime < leaseStarttime, and treats string "false" as false', async () => {
    const hRes = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'JOINT',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `M2-ALIGN-${Date.now()}`,
        doorNumber: `AL-${Date.now().toString().slice(-4)}`,
        roomCount: 3,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '双向对齐房东',
        landlordPhone: '13811112222',
        hostingStartTime: '2026-12-01',
        hostingEndTime: '2029-11-30',
        limitYear: 3,
        joePrice: '2600.00',
        depositMoney: '2600.00',
        paymentMethod: 3,
      },
    });
    expect(hRes.status).toBe(201);
    const housingId = hRes.json.data.id as string;
    const roomA = hRes.json.data.rooms[0].id as string;
    const roomB = hRes.json.data.rooms[1].id as string;
    const roomC = hRes.json.data.rooms[2].id as string;
    createdHousingIds.push(housingId);
    createdRoomIds.push(roomA, roomB, roomC);

    // 1. previewContractBills with leaseEndtime < hostingEndTime & alignLandlord: true -> aligned to 2029-11-30 (3 annual stages)
    const alignedPrev = await req('POST', '/api/v1/contracts/preview-bills', {
      token: adminToken,
      body: {
        housingId,
        roomId: roomA,
        rentType: 'TENANT_RECEIVABLE',
        leaseStarttime: '2026-12-01',
        leaseEndtime: '2027-05-31',
        limitYear: 0,
        limitMonth: 6,
        leasePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 12,
        alignLandlord: true,
      },
    });
    expect(alignedPrev.status).toBe(200);
    expect(alignedPrev.json.data.totalStages).toBe(3);
    expect(alignedPrev.json.data.stages[2].endDate).toBe('2029-11-30');

    // 2. Register tenant with leaseEndtime < hostingEndTime & alignLandlord: true -> extends to 2029-11-30, updates limitYear=3, stages=3, validates annual otherFee
    const extendSign = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: {
        roomId: roomA,
        housingId,
        businessType: 'JOINT',
        tenantNature: 'PERSONAL',
        name: '向后对齐租客',
        phone: '13966661111',
        leaseStarttime: '2026-12-01',
        leaseEndtime: '2027-05-31',
        limitYear: 0,
        limitMonth: 6,
        leasePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 12,
        alignLandlord: true,
        otherFees: [{ costName: '年付服务费', costMethod: 15, costMoney: '500.00' }],
      },
    });
    expect(extendSign.status).toBe(201);
    createdContractIds.push(extendSign.json.data.id);
    expect(extendSign.json.data.contractEnd).toBe('2029-11-30');
    expect(extendSign.json.data.contractExtrasJson.limitYear).toBe(3);
    expect(extendSign.json.data.contractExtrasJson.limitMonth).toBe(0);
    expect(extendSign.json.data.contractExtrasJson.limitDay).toBe(0);
    expect(extendSign.json.data.rentStages).toHaveLength(3);
    expect(extendSign.json.data.rentStages[2].endDate).toBe('2029-11-30');

    // 3. hostingEndTime < leaseStarttime with alignLandlord: true -> 400 VALIDATION_ERROR (both preview and register)
    const badAlignPrev = await req('POST', '/api/v1/contracts/preview-bills', {
      token: adminToken,
      body: {
        housingId,
        roomId: roomB,
        rentType: 'TENANT_RECEIVABLE',
        leaseStarttime: '2030-01-01',
        leaseEndtime: '2030-12-31',
        leasePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 1,
        alignLandlord: true,
      },
    });
    expect(badAlignPrev.status).toBe(400);

    const badAlignSign = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: {
        roomId: roomB,
        housingId,
        businessType: 'JOINT',
        tenantNature: 'PERSONAL',
        name: '越界起租客',
        phone: '13966662222',
        leaseStarttime: '2030-01-01',
        leaseEndtime: '2030-12-31',
        leasePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 1,
        alignLandlord: true,
      },
    });
    expect(badAlignSign.status).toBe(400);

    // 4. String alignLandlord: 'false' must NOT be treated as truthy
    const strFalseExceed = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: {
        roomId: roomB,
        housingId,
        businessType: 'JOINT',
        tenantNature: 'PERSONAL',
        name: '字符串False超期客',
        phone: '13966663333',
        leaseStarttime: '2026-12-01',
        leaseEndtime: '2030-12-31',
        leasePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 1,
        alignLandlord: 'false',
      },
    });
    expect(strFalseExceed.status).toBe(400);

    const strFalseKeep = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: {
        roomId: roomC,
        housingId,
        businessType: 'JOINT',
        tenantNature: 'PERSONAL',
        name: '字符串False不对齐客',
        phone: '13966664444',
        salesmanMemberId: DEMO_IDS.memberAlphaAgent,
        helperMemberId: DEMO_IDS.memberAlphaMgr,
        leaseStarttime: '2026-12-01',
        leaseEndtime: '2027-11-30',
        leasePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 1,
        alignLandlord: 'false',
      },
    });
    expect(strFalseKeep.status).toBe(201);
    createdContractIds.push(strFalseKeep.json.data.id);
    expect(strFalseKeep.json.data.contractEnd).toBe('2027-11-30');

    // 5. Signing tenant contract syncs lease-out salesmanMemberId & helperMemberId onto Room
    const signRoomC = await req('POST', `/api/v1/contracts/${strFalseKeep.json.data.id}/sign`, {
      token: adminToken,
      body: { signMode: 'PAPER_UPLOAD', paperFileUrls: ['https://example.com/align-sign.pdf'] },
    });
    expect(signRoomC.status).toBe(200);
    const roomCDetail = await req('GET', `/api/v1/rooms/${roomC}`, { token: adminToken });
    expect(roomCDetail.status).toBe(200);
    expect(roomCDetail.json.data.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAgent);
    expect(roomCDetail.json.data.helperMemberId).toBe(DEMO_IDS.memberAlphaMgr);
  });

  it('R2 Remediation (Items 1-8): F4 same-salesman 400, F5 transferType=2 without afterStoreId, F6 cross-store groupId, auto houseCode, check-overlap?housingId, annualFreeRentDays, freeRentType=2 days & extendType 1..5', async () => {
    // Item 2: F4 same old/new salesman with transferSide -> 400 VALIDATION_ERROR
    const sameSalesmanRes = await req('POST', '/api/v1/housings/batch-salesman', {
      token: adminToken,
      body: {
        businessType: 'WHOLE',
        transferSide: 'LANDLORD',
        oldSalesmanMemberId: DEMO_IDS.memberAlphaAgent,
        newSalesmanMemberId: DEMO_IDS.memberAlphaAgent,
      },
    });
    expect(sameSalesmanRes.status).toBe(400);

    // Item 3: F5 transferType=2 without afterStoreId
    const g1Id = randomUUID();
    const g2Id = randomUUID();
    createdGroupIds.push(g1Id, g2Id);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.storeGroup.createMany({
        data: [
          { id: g1Id, companyId: DEMO_IDS.companyAlpha, storeId: DEMO_IDS.storePudong, groupName: `M2组1-${Date.now()}` },
          { id: g2Id, companyId: DEMO_IDS.companyAlpha, storeId: DEMO_IDS.storePudong, groupName: `M2组2-${Date.now()}` },
        ],
      });
    });

    const grpH = await req('POST', '/api/v1/housings', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        groupId: g1Id,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        doorNumber: `G1-${Date.now().toString().slice(-4)}`,
        roomCount: 1,
        defaultPricingAmount: '3100.00',
      },
    });
    // Item 5: omitted houseCode auto-generated!
    expect(grpH.status).toBe(201);
    expect(typeof grpH.json.data.houseCode).toBe('string');
    expect(grpH.json.data.houseCode.length).toBeGreaterThan(0);
    createdHousingIds.push(grpH.json.data.id);
    for (const r of grpH.json.data.rooms) createdRoomIds.push(r.id);

    const grpPrev = await req('POST', '/api/v1/housings/transfer-store/preview', {
      token: adminToken,
      body: {
        transferType: 2,
        businessType: 'WHOLE',
        beforeStoreId: DEMO_IDS.storePudong,
        beforeGroupId: g1Id,
        afterGroupId: g2Id,
        housingIds: [grpH.json.data.id],
      },
    });
    expect(grpPrev.status).toBe(200);
    expect(grpPrev.json.data.affectedHousingCount).toBe(1);

    const grpExec = await req('POST', '/api/v1/housings/transfer-store', {
      token: adminToken,
      body: {
        transferType: 2,
        businessType: 'WHOLE',
        beforeStoreId: DEMO_IDS.storePudong,
        beforeGroupId: g1Id,
        afterGroupId: g2Id,
        housingIds: [grpH.json.data.id],
      },
    });
    expect(grpExec.status).toBe(200);
    expect(grpExec.json.data.transferredHousingCount).toBe(1);

    const grpAfter = await req('GET', `/api/v1/housings/${grpH.json.data.id}`, { token: adminToken });
    expect(grpAfter.status).toBe(200);
    expect(grpAfter.json.data.groupId).toBe(g2Id);
    expect(grpAfter.json.data.storeId).toBe(DEMO_IDS.storePudong);

    const crossStoreHousing = {
      storeId: DEMO_IDS.storeXuhui,
      communityId: DEMO_IDS.communityAlpha1,
      businessType: 'CENTRALIZED',
      trustType: 'SELF_OWNED',
      roomTypes: [{ roomTypeName: '测试跨店房型', pricingAmount: '2900.00', roomNumbers: ['901'] }],
    };
    const denied = await req('POST', '/api/v1/housings', { token: agentToken, body: crossStoreHousing });
    expect(denied.status).toBe(403);

    const crossStoreH = await req('POST', '/api/v1/housings', { token: adminToken, body: crossStoreHousing });
    expect(crossStoreH.status).toBe(201);
    expect(crossStoreH.json.data.storeId).toBe(DEMO_IDS.storeXuhui);
    expect(crossStoreH.json.data.groupId).toBeNull();
    createdHousingIds.push(crossStoreH.json.data.id);
    for (const room of crossStoreH.json.data.rooms) createdRoomIds.push(room.id);

    // Item 7a: preview-bills annualFreeRentDays === [33, 33, 34]
    const frPreview = await req('POST', '/api/v1/housings/preview-bills', {
      token: adminToken,
      body: {
        trustType: 'LEASED_FROM_LANDLORD',
        hostingStartTime: '2026-12-01',
        hostingEndTime: '2029-11-30',
        limitYear: 3,
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 1,
        freeRentType: 2,
        freeRentYear: 0,
        freeRentMonth: 3,
        freeRentDay: 10,
      },
    });
    expect(frPreview.status).toBe(200);
    expect(frPreview.json.data.annualFreeRentDays).toEqual([33, 33, 34]);

    // Item 8a: extendType=2 with extendLeaseDay=0 -> 400
    const badExtend2 = await req('POST', '/api/v1/housings', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        doorNumber: `EX2-${Date.now().toString().slice(-4)}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '延租校验',
        landlordPhone: '13811110002',
        hostingStartTime: '2026-12-01',
        hostingEndTime: '2027-11-30',
        joePrice: '2200.00',
        extendType: 2,
        extendLeaseDay: 0,
      },
    });
    expect(badExtend2.status).toBe(400);

    // Item 8b: extendType=1 normalizes extendLeaseDay=0 & extendRepairAmount='0.00' + returns on detail;
    // Item 7b: freeRentType=2 persists freeRentDays >= 30 on landlord contract!
    const plan1H = await req('POST', '/api/v1/housings', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        doorNumber: `EX1-${Date.now().toString().slice(-4)}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        landlordNature: 'PERSONAL',
        landlordName: '延租方案一',
        landlordPhone: '13811110001',
        hostingStartTime: '2026-12-01',
        hostingEndTime: '2028-11-30',
        joePrice: '2200.00',
        depositMoney: '2200.00',
        paymentMethod: 1,
        freeRentType: 2,
        freeRentMonth: 1,
        freeRentDay: 0,
        extendType: 1,
        extendLeaseDay: 15,
        extendRepairAmount: '500.00',
      },
    });
    expect(plan1H.status).toBe(201);
    const plan1Id = plan1H.json.data.id as string;
    const plan1LcId = plan1H.json.data.landlordContractId as string;
    createdHousingIds.push(plan1Id);
    createdContractIds.push(plan1LcId);
    for (const r of plan1H.json.data.rooms) createdRoomIds.push(r.id);

    const plan1Detail = await req('GET', `/api/v1/housings/${plan1Id}`, { token: adminToken });
    expect(plan1Detail.status).toBe(200);
    expect(plan1Detail.json.data.extendType).toBe(1);
    expect(plan1Detail.json.data.extendLeaseDay).toBe(0);
    expect(Number(plan1Detail.json.data.extendRepairAmount)).toBe(0);

    const lcDetail = await req('GET', `/api/v1/contracts/${plan1LcId}`, { token: adminToken });
    expect(lcDetail.status).toBe(200);
    expect(lcDetail.json.data.freeRentDays).toBeGreaterThanOrEqual(30);

    const plan1HouseCode = plan1Detail.json.data.houseCode as string;
    const lcSearch = await req(
      'GET',
      `/api/v1/contracts?rentType=LANDLORD_PAYABLE&keyword=${encodeURIComponent(plan1HouseCode)}`,
      { token: adminToken },
    );
    expect(lcSearch.status).toBe(200);
    const matchedLc = (lcSearch.json.data as Array<Record<string, unknown>>).find(
      (c) => c.id === plan1LcId,
    );
    expect(matchedLc).toBeTruthy();
    expect(matchedLc?.housingId).toBe(plan1Id);
    expect(matchedLc?.houseCodeSnapshot).toBe(plan1HouseCode);

    // Item 6: check-overlap?housingId=...&leaseStartTime=...&leaseEndTime=...
    const overlapYes = await req(
      'GET',
      `/api/v1/housings/check-overlap?housingId=${plan1Id}&leaseStartTime=2027-06-01&leaseEndTime=2028-05-31`,
      { token: adminToken },
    );
    expect(overlapYes.status).toBe(200);
    expect(overlapYes.json.data.hasOverlap).toBe(true);
    expect(overlapYes.json.data.overlappingContractId).toBe(plan1LcId);

    const overlapNo = await req(
      'GET',
      `/api/v1/housings/check-overlap?housingId=${plan1Id}&leaseStartTime=2030-01-01&leaseEndTime=2030-12-31`,
      { token: adminToken },
    );
    expect(overlapNo.status).toBe(200);
    expect(overlapNo.json.data.hasOverlap).toBe(false);

    // Item 1: CRM reserve-housings batch-salesman
    const rhRes = await req('POST', '/api/v1/crm/reserve-housings', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        businessType: 'WHOLE',
        plateType: 'PRIVATE',
        propertyAddress: `M2储备房-${Date.now()}`,
        ownerSurname: '周业主',
        ownerPhone: '13899998888',
      },
    });
    expect(rhRes.status).toBe(201);
    createdReserveHousingIds.push(rhRes.json.data.id);

    const rhBatch = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
      token: adminToken,
      body: {
        operationId: randomUUID(),
        targetType: 'RESERVE_HOUSING',
        ids: [rhRes.json.data.id],
        newSalesmanMemberId: DEMO_IDS.memberAlphaMgr,
      },
    });
    expect(rhBatch.status).toBe(200);
    expect(rhBatch.json.data.updatedCount).toBe(1);
  });

  it('R2 Remediation (Items 9-16): FILED verify gate, RENTAL_DEFAULT age limit, preview-bills giveDays netRent, periodic otherFees fallback, IN_PROGRESS/contract checkout guard, activeHelperName masking, frozen housing VisibleRangePolicy & canonical CoreField keys', async () => {
    const genIdCard = (ageYears: number): string => {
      // 年龄校验的 referenceDate 是本用例固定的合同开始日 2026-12-01，
      // 生日必须相对同一天生成，否则 UTC 日期跨过合同开始日后年龄会少 1 岁。
      const reference = new Date('2026-12-01T00:00:00Z');
      const yyyy = String(reference.getUTCFullYear() - ageYears).padStart(4, '0');
      const mm = String(reference.getUTCMonth() + 1).padStart(2, '0');
      const dd = String(reference.getUTCDate()).padStart(2, '0');
      const body17 = `310115${yyyy}${mm}${dd}001`;
      const w = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
      const chk = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'];
      let s = 0;
      for (let i = 0; i < 17; i += 1) s += Number(body17[i]) * w[i]!;
      return `${body17}${chk[s % 11]}`;
    };

    // Create WHOLE housing + room for F7 checks
    const hRes = await req('POST', '/api/v1/housings', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'SELF_OWNED',
        doorNumber: `R2-${Date.now().toString().slice(-4)}`,
        roomCount: 1,
        defaultPricingAmount: '3200.00',
      },
    });
    expect(hRes.status).toBe(201);
    const hId = hRes.json.data.id as string;
    const rId = hRes.json.data.rooms[0].id as string;
    createdHousingIds.push(hId);
    createdRoomIds.push(rId);

    // Item 11: preview-bills with giveDays=5 -> D01 赠送天数不改金额，首期仍为 3000
    const tPrev = await req('POST', '/api/v1/contracts/preview-bills', {
      token: adminToken,
      body: {
        rentType: 'TENANT_RECEIVABLE',
        housingId: hId,
        roomId: rId,
        contractStart: '2026-12-01',
        contractEnd: '2027-05-31',
        rentPrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethodCode: 'monthly',
        beforePostpone: 'ADVANCE',
        advanceDay: 10,
        freeRentDays: 5,
        giveDays: 5,
      },
    });
    expect(tPrev.status).toBe(200);
    // 全房通口径：第 1 期应收日 = 账期起日，不再提前。
    expect(tPrev.json.data.stages[0].dueDate).toBe('2026-12-01');
    // D01：登记租客全房通预览里赠送天数不按天扣减房租。
    expect(Number(tPrev.json.data.stages[0].netRentAmount)).toBe(3000);

    // Item 10: RENTAL_DEFAULT age limit (18..65)
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const baseRental =
        origRentalWhole && typeof origRentalWhole === 'object' ? (origRentalWhole as Record<string, unknown>) : {};
      await tx.businessRuleConfig.upsert({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: DEMO_IDS.companyAlpha,
            scopeType: 'COMPANY',
            scopeId: DEMO_IDS.companyAlpha,
            ruleDomain: 'RENTAL_DEFAULT',
            ruleKey: 'rental_defaults:WHOLE',
          },
        },
        create: {
          companyId: DEMO_IDS.companyAlpha,
          scopeType: 'COMPANY',
          scopeId: DEMO_IDS.companyAlpha,
          ruleDomain: 'RENTAL_DEFAULT',
          businessType: 'WHOLE',
          ruleKey: 'rental_defaults:WHOLE',
          rulePayload: {
            ...baseRental,
            tenantAgeLimitStatus: true,
            tenantAgeLimitLessValue: 18,
            tenantAgeLimitGreaterValue: 65,
          } as never,
        },
        update: {
          rulePayload: {
            ...baseRental,
            tenantAgeLimitStatus: true,
            tenantAgeLimitLessValue: 18,
            tenantAgeLimitGreaterValue: 65,
          } as never,
        },
      });
    });

    const age17Res = await req('POST', '/api/v1/contracts', {
      token: adminToken,
      body: {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        housingId: hId,
        roomId: rId,
        counterpartyName: '十七岁租客',
        counterpartyPhone: '13911110017',
        counterpartyIdType: 'ID_CARD',
        counterpartyIdNumber: genIdCard(17),
        contractStart: '2026-12-01',
        contractEnd: '2027-05-31',
        rentPrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethodCode: 'monthly',
      },
    });
    expect(age17Res.status).toBe(400);

    const age66Res = await req('POST', '/api/v1/contracts', {
      token: adminToken,
      body: {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        housingId: hId,
        roomId: rId,
        counterpartyName: '六十六岁租客',
        counterpartyPhone: '13911110066',
        counterpartyIdType: 'ID_CARD',
        counterpartyIdNumber: genIdCard(66),
        contractStart: '2026-12-01',
        contractEnd: '2027-05-31',
        rentPrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethodCode: 'monthly',
      },
    });
    expect(age66Res.status).toBe(400);

    // Restore RENTAL_DEFAULT immediately
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      if (origRentalWhole) {
        await tx.businessRuleConfig.updateMany({
          where: {
            companyId: DEMO_IDS.companyAlpha,
            scopeType: 'COMPANY',
            scopeId: DEMO_IDS.companyAlpha,
            ruleDomain: 'RENTAL_DEFAULT',
            ruleKey: 'rental_defaults:WHOLE',
          },
          data: { rulePayload: origRentalWhole as never },
        });
      } else {
        await tx.businessRuleConfig.deleteMany({
          where: {
            companyId: DEMO_IDS.companyAlpha,
            scopeType: 'COMPANY',
            scopeId: DEMO_IDS.companyAlpha,
            ruleDomain: 'RENTAL_DEFAULT',
            ruleKey: 'rental_defaults:WHOLE',
          },
        });
      }
    });

    // Item 12: Periodic otherFees without limit* (6-month lease + costMethod=15 -> 400; costMethod=6 -> allowed)
    const badFeeNoLimit = await req('POST', '/api/v1/contracts', {
      token: adminToken,
      body: {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        housingId: hId,
        roomId: rId,
        counterpartyName: '年付超期客',
        counterpartyPhone: '13911110099',
        contractStart: '2026-12-01',
        contractEnd: '2027-05-31',
        rentPrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethodCode: 'monthly',
        otherFees: [{ costName: '年付服务费', costMethod: 15, costMoney: '600.00' }],
      },
    });
    expect(badFeeNoLimit.status).toBe(400);

    // Item 9: requirePropertyVerifyBeforeSign accepts 'FILED'
    const baseGate =
      origContractGates && typeof origContractGates === 'object' ? (origContractGates as Record<string, unknown>) : {};
    const filedVerifyId = randomUUID();
    createdVerifyIds.push(filedVerifyId);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.businessRuleConfig.upsert({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: DEMO_IDS.companyAlpha,
            scopeType: 'COMPANY',
            scopeId: DEMO_IDS.companyAlpha,
            ruleDomain: 'AUDIT_GATE',
            ruleKey: 'contract_gates',
          },
        },
        create: {
          companyId: DEMO_IDS.companyAlpha,
          scopeType: 'COMPANY',
          scopeId: DEMO_IDS.companyAlpha,
          ruleDomain: 'AUDIT_GATE',
          ruleKey: 'contract_gates',
          rulePayload: { ...baseGate, requirePropertyVerifyBeforeSign: true } as never,
        },
        update: {
          rulePayload: { ...baseGate, requirePropertyVerifyBeforeSign: true } as never,
        },
      });
      await tx.propertyVerifyRecord.create({
        data: {
          id: filedVerifyId,
          companyId: DEMO_IDS.companyAlpha,
          verifyNo: `HY-FILED-${Date.now().toString().slice(-5)}`,
          roomId: rId,
          houseCode: hRes.json.data.houseCode,
          roomAddress: '101',
          cityName: '上海',
          verifyChannel: 'SH_GOV',
          verifyStatus: 'FILED',
          verifiedAt: new Date(),
          operatorName: '备案测试员',
        },
      });
    });

    const precheckFiled = await req('GET', `/api/v1/rooms/${rId}/sign-precheck`, { token: adminToken });
    expect(precheckFiled.status).toBe(200);
    expect(precheckFiled.json.data.canSign).toBe(true);

    // Item 12 (quarterly costMethod=6 on 6-month lease without limit* succeeds!) + Item 9 (sign with FILED)
    const okSignFiled = await req('POST', '/api/v1/contracts', {
      token: adminToken,
      body: {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        housingId: hId,
        roomId: rId,
        counterpartyName: '备案签约客',
        counterpartyPhone: '13922220001',
        counterpartyIdType: 'ID_CARD',
        counterpartyIdNumber: genIdCard(25),
        contractStart: '2026-12-01',
        contractEnd: '2027-05-31',
        rentPrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethodCode: 'monthly',
        salesmanMemberId: DEMO_IDS.memberAlphaAgent,
        helperMemberId: DEMO_IDS.memberAlphaMgr,
        otherFees: [{ costName: '季度保洁费', costMethod: 6, costMoney: '150.00' }],
      },
    });
    expect(okSignFiled.status).toBe(201);
    const cId = okSignFiled.json.data.id as string;
    createdContractIds.push(cId);

    // Restore AUDIT_GATE
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      if (origContractGates) {
        await tx.businessRuleConfig.updateMany({
          where: { companyId: DEMO_IDS.companyAlpha, ruleDomain: 'AUDIT_GATE', ruleKey: 'contract_gates' },
          data: { rulePayload: origContractGates as never },
        });
      }
    });

    // Sign contract so room becomes LEASED & has activeContractId
    const signRes = await req('POST', `/api/v1/contracts/${cId}/sign`, {
      token: adminToken,
      body: { signMode: 'PAPER_UPLOAD', paperFileUrls: ['https://example.com/test.pdf'] },
    });
    expect(signRes.status).toBe(200);

    // Item 13: Active checkout guard (IN_PROGRESS CheckoutSubleaseRequest & contract-level TENANT_CHECKOUT approval)
    const hCheckoutRes = await req('POST', '/api/v1/housings', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'SELF_OWNED',
        doorNumber: `CHK-${Date.now().toString().slice(-4)}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
      },
    });
    expect(hCheckoutRes.status).toBe(201);
    const chkHId = hCheckoutRes.json.data.id as string;
    const chkRId = hCheckoutRes.json.data.rooms[0].id as string;
    createdHousingIds.push(chkHId);
    createdRoomIds.push(chkRId);

    const chkReqId = randomUUID();
    createdCheckoutReqIds.push(chkReqId);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.checkoutSubleaseRequest.create({
        data: {
          id: chkReqId,
          companyId: DEMO_IDS.companyAlpha,
          roomId: chkRId,
          contractId: cId,
          requestType: 'CHECKOUT',
          status: 'IN_PROGRESS',
          expectedDate: new Date('2026-12-15T00:00:00Z'),
          reason: '测试退房进行中拦截',
        },
      });
    });

    const precheckInProg = await req('GET', `/api/v1/rooms/${chkRId}/sign-precheck`, { token: adminToken });
    expect(precheckInProg.status).toBe(200);
    expect(precheckInProg.json.data.canSign).toBe(false);

    const signBlockedInProg = await req('POST', '/api/v1/contracts', {
      token: adminToken,
      body: {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        housingId: chkHId,
        roomId: chkRId,
        counterpartyName: '退房拦截客',
        counterpartyPhone: '13922220002',
        contractStart: '2026-12-01',
        contractEnd: '2027-05-31',
        rentPrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethodCode: 'monthly',
      },
    });
    expect(signBlockedInProg.status).toBe(409);

    // Item 14 & Item 16: Restricted position (viewTenantsHelperName: false + canonical CoreField protection)
    const restUserId = randomUUID();
    const restMemberId = randomUUID();
    createdUserIds.push(restUserId);
    createdMemberIds.push(restMemberId);
    const restAccount = `rest.m2.${Date.now()}@demo.local`;

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.businessRuleConfig.upsert({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: DEMO_IDS.companyAlpha,
            scopeType: 'COMPANY',
            scopeId: DEMO_IDS.companyAlpha,
            ruleDomain: 'CRM_PROTECT',
            ruleKey: 'RBAC_CORE_FIELDS_CONFIG',
          },
        },
        create: {
          companyId: DEMO_IDS.companyAlpha,
          scopeType: 'COMPANY',
          scopeId: DEMO_IDS.companyAlpha,
          ruleDomain: 'CRM_PROTECT',
          ruleKey: 'RBAC_CORE_FIELDS_CONFIG',
          rulePayload: {
            WHOLE: {
              landlordFields: { purchasePrice: true, houseDeposit: true, bankCardNo: true, startDate: true, expireDate: true },
              tenantFields: { assistantName: true, tenantPhone: true },
              creatorSelfBypass: false,
              salesmanSelfBypass: false,
              butlerSelfBypass: false,
            },
          } as never,
        },
        update: {
          rulePayload: {
            WHOLE: {
              landlordFields: { purchasePrice: true, houseDeposit: true, bankCardNo: true, startDate: true, expireDate: true },
              tenantFields: { assistantName: true, tenantPhone: true },
              creatorSelfBypass: false,
              salesmanSelfBypass: false,
              butlerSelfBypass: false,
            },
          } as never,
        },
      });
    });

    const restSlice = {
      landlordFields: { purchasePrice: false, houseDeposit: false, bankCardNo: false, startDate: false, expireDate: false },
      tenantFields: { assistantName: false, tenantPhone: false },
      creatorSelfBypass: false,
      salesmanSelfBypass: false,
      butlerSelfBypass: false,
    };
    const restPosRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `M2REST-${Date.now().toString().slice(-6)}`,
        roleName: `M2协办与核心字段受限岗-${Date.now().toString().slice(-4)}`,
        dataRange: 'STORE',
        viewHousingDataMode: 1,
        authCodes: [
          'lease:housing:view',
          'lease:housing:write',
          'whole_look__housing_info',
          'whole_look_tenant_info',
          'contract:treaty:view',
        ],
        fieldMaskingConfig: {
          viewTenantsHelperName: false,
          viewTenantsPhone: false,
          viewHouseJoePrice: false,
        },
        corePermissions: { WHOLE: restSlice, JOINT: restSlice, CENTRALIZED: restSlice },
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
    expect(restPosRes.status).toBe(201);
    const restPosId = restPosRes.json.data.id as string;
    createdPositionIds.push(restPosId);

    await prisma.userAccount.create({
      data: {
        id: restUserId,
        username: restAccount,
        realName: 'M2受限测试员',
        phoneEncrypted: 'enc-rest',
        phoneHash: `rest-hash-${restUserId}`,
        phoneMasked: '139****1111',
        passwordHash: hashPassword('DemoPass123!'),
        status: 'ACTIVE',
      },
    });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: restMemberId,
          companyId: DEMO_IDS.companyAlpha,
          userId: restUserId,
          displayName: 'M2受限测试员',
          userNumber: `M2REST-${Date.now().toString().slice(-6)}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: DEMO_IDS.storePudong,
          positionId: restPosId,
          employmentStatus: 'ACTIVE',
        },
      });
    });

    const restLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: restAccount, password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    expect(restLogin.status).toBe(200);
    const restToken = restLogin.json.data.tokens.accessToken as string;

    // Item 14: activeHelperName & helperName populated for admin, masked with '*' for restricted position!
    const adminRoom = await req('GET', `/api/v1/rooms/${rId}`, { token: adminToken });
    expect(adminRoom.status).toBe(200);
    expect(adminRoom.json.data.activeHelperName).toBeTruthy();
    expect(adminRoom.json.data.activeHelperName).not.toContain('*');

    const restRoom = await req('GET', `/api/v1/rooms/${rId}`, { token: restToken });
    expect(restRoom.status).toBe(200);
    expect(restRoom.json.data.activeHelperName).toBeTruthy();
    expect(restRoom.json.data.activeHelperName).toContain('*');
    expect(restRoom.json.data.activeContract.helperName).toContain('*');

    const restProfile = await req('GET', `/api/v1/rooms/${rId}/profile`, { token: restToken });
    expect(restProfile.status).toBe(200);
    expect(restProfile.json.data.room.activeHelperName).toContain('*');

    const restContract = await req('GET', `/api/v1/contracts/${cId}`, { token: restToken });
    expect(restContract.status).toBe(200);
    expect(restContract.json.data.helperName).toContain('*');

    // Item 16: Canonical core field keys enforced on PATCH /housings/:id (houseDeposit, startDate)
    const coreDenyDeposit = await req('PATCH', `/api/v1/housings/${hId}`, {
      token: restToken,
      body: { version: 1, depositMoney: '5000.00' },
    });
    expect(coreDenyDeposit.status).toBe(403);

    const coreDenyStart = await req('PATCH', `/api/v1/housings/${hId}`, {
      token: restToken,
      body: { version: 1, hostingStartTime: '2026-12-05' },
    });
    expect(coreDenyStart.status).toBe(403);

    // Also verify contract-level ApprovalInstance (bizScene: TENANT_CHECKOUT, bizEntityId: contractId) blocks sign-precheck
    const chkAppId = randomUUID();
    createdApprovalIds.push(chkAppId);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.approvalInstance.create({
        data: {
          id: chkAppId,
          companyId: DEMO_IDS.companyAlpha,
          approvalNo: `SP-CHK-${Date.now().toString().slice(-6)}`,
          bizScene: 'TENANT_CHECKOUT',
          bizEntityType: 'ContractTreaty',
          bizEntityId: cId,
          requiredAuthCode: 'approval:business:decide',
          storeId: DEMO_IDS.storePudong,
          applicantMemberId: DEMO_IDS.memberAlphaAdmin,
          auditStatus: 'PENDING',
        },
      });
    });
    const precheckContractApproval = await req('GET', `/api/v1/rooms/${rId}/sign-precheck`, { token: adminToken });
    expect(precheckContractApproval.status).toBe(200);
    expect(precheckContractApproval.json.data.canSign).toBe(false);

    // Item 15: VisibleRangePolicy blocks frozen-only housing on GET /housings/:id, classic-bundle & landlord-detail
    const freezeRes = await req('POST', `/api/v1/rooms/${chkRId}/operational-flags`, {
      token: adminToken,
      body: { isFrozen: true, version: hCheckoutRes.json.data.rooms[0].version ?? 1 },
    });
    expect(freezeRes.status).toBe(200);

    const agentHDetail = await req('GET', `/api/v1/housings/${chkHId}`, { token: agentToken });
    expect(agentHDetail.status).toBe(404);
    const agentHBundle = await req('GET', `/api/v1/housings/${chkHId}/classic-bundle`, { token: agentToken });
    expect(agentHBundle.status).toBe(404);
    const agentHLandlord = await req('GET', `/api/v1/housings/${chkHId}/landlord-detail`, { token: agentToken });
    expect(agentHLandlord.status).toBe(404);
  });

  it('M2 Patch (P1/P2/P3): Contracts Zod schemas, getContractDetail useType, updateTenantContract cohabitants masking & getLandlordDetail/updateHousingLandlord terms & remakeBill', async () => {
    // 1. Zod Schema compatibility checks
    const validTenantPayload = {
      version: 1,
      cohabitants: [
        {
          name: '同住甲',
          sourceIndex: 0,
          clearPhone: true,
          clearIdNumber: false,
          phone: null,
          idNumber: '',
          checkTime: null,
          moveTime: null,
        },
      ],
    };
    expect(UpdateTenantSchema.safeParse(validTenantPayload).success).toBe(true);
    expect(
      UpdateTenantSchema.safeParse({
        version: 1,
        cohabitants: [{ name: '非法索引', sourceIndex: -1 }],
      }).success,
    ).toBe(false);
    expect(
      UpdateTenantSchema.safeParse({
        version: 1,
        cohabitants: [{ name: '小数索引', sourceIndex: 0.5 }],
      }).success,
    ).toBe(false);

    expect(
      UpdateHousingLandlordSchema.safeParse({
        version: 1,
        advanceType: 'FIXED',
        advanceDays: 3,
        escalationType: 1,
        externalPreFreeRentDays: 15,
        freeDays: 30,
      }).success,
    ).toBe(true);

    // 2. Setup housing + landlord contract (FIXED day=15, freeRentType=2, addType=1)
    const createLandlordRes = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        doorNumber: `PATCH-${Date.now().toString().slice(-4)}`,
        roomCount: 1,
        defaultPricingAmount: '4200.00',
        landlordNature: 'PERSONAL',
        landlordName: '补丁房东',
        landlordPhone: '13811119999',
        salesmanMemberId: DEMO_IDS.memberAlphaAgent,
        helperMemberId: DEMO_IDS.memberAlphaMgr,
        butlerMemberId: DEMO_IDS.memberAlphaAdmin,
        hostingStartTime: '2026-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
        beforePostpone: 'FIXED',
        advanceDay: 5,
        fixedDay: 15,
        freeRentType: 2,
        freeRentMonth: 1,
        freeRentDay: 0,
        addType: 1,
        escalationValues: [0, 5],
      },
    });
    expect(createLandlordRes.status).toBe(201);
    const housingId = createLandlordRes.json.data.id as string;
    const roomId = createLandlordRes.json.data.rooms[0].id as string;
    const landlordContractId = createLandlordRes.json.data.landlordContractId as string;
    createdHousingIds.push(housingId);
    createdRoomIds.push(roomId);
    createdContractIds.push(landlordContractId);

    // 4. getLandlordDetail dual-naming echo
    const ldDetail1 = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(ldDetail1.status).toBe(200);
    const lc1 = ldDetail1.json.data.landlordContract;
    expect(lc1.beforePostpone).toBe('FIXED');
    expect(lc1.advanceType).toBe('FIXED');
    expect(lc1.advanceDay).toBe(5);
    expect(lc1.advanceDays).toBe(5);
    expect(lc1.fixedDay).toBe(15);
    expect(lc1.freeRentType).toBe(2);
    expect(lc1.freeRentDays).toBeGreaterThanOrEqual(30);
    expect(lc1.freeRentConfig).toMatchObject({ freeRentMonth: 1 });
    expect(lc1.addType).toBe(1);
    expect(lc1.escalationType).toBe(1);
    expect(lc1.escalationConfig).toMatchObject({ escalationValues: [0, 5] });
    expect(lc1.priceUnit).toBe('PER_MONTH');

    // 5a. updateHousingLandlord with frontend field names & needRemakeBill=true
    const updFrontend = await req('PUT', `/api/v1/housings/${housingId}/landlord`, {
      token: adminToken,
      body: {
        version: ldDetail1.json.data.version,
        beforePostpone: 'POSTPONE',
        advanceDay: 7,
        freeRentType: 1,
        freeRentYear: 0,
        freeRentMonth: 0,
        freeRentDay: 10,
        addType: 2,
        escalationValues: [0, 200],
        needRemakeBill: true,
      },
    });
    expect(updFrontend.status).toBe(200);

    const ldDetail2 = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(ldDetail2.status).toBe(200);
    const lc2 = ldDetail2.json.data.landlordContract;
    expect(lc2.beforePostpone).toBe('POSTPONE');
    expect(lc2.advanceType).toBe('POSTPONE');
    expect(lc2.advanceDay).toBe(7);
    expect(lc2.advanceDays).toBe(7);
    expect(lc2.fixedDay).toBeNull();
    expect(lc2.freeRentType).toBe(1);
    expect(lc2.freeRentDays).toBe(10);
    expect(lc2.addType).toBe(2);
    expect(lc2.escalationType).toBe(2);
    expect(lc2.escalationConfig).toMatchObject({ escalationValues: [0, 200] });

    const pendingBills2 = lc2.bills.filter((b: { billStatus: string }) => b.billStatus === 'PENDING');
    // 8 期房租 + 1 张独立押金单。
    expect(pendingBills2.length).toBe(9);
    const p1 = pendingBills2.find((b: { billTerm: string }) => b.billTerm === '第1期');
    // Stage 1 starts 2026-01-01 -> POSTPONE 7 days = 2026-01-08
    expect(p1.tradeDate).toBe('2026-01-08');
    // Stage 1 has 10 days free rent deduction (1000.00): 3000*3 - 1000 = 8000.00（押金已单列）。
    expect(Number(p1.receivableAmount)).toBe(8000);
    // Year 2 Stage 5 (2027-01-01..2027-03-31) uses escalated 3200/mo -> 9600.00
    const p5 = pendingBills2.find((b: { billTerm: string }) => b.billTerm === '第5期');
    expect(Number(p5.receivableAmount)).toBe(9600);

    // 5b. updateHousingLandlord with backend aliases & needRemakeBill=true
    const updAliases = await req('PATCH', `/api/v1/housings/${housingId}`, {
      token: adminToken,
      body: {
        version: ldDetail2.json.data.version,
        advanceType: 'FIXED',
        advanceDays: 3,
        fixedDay: 20,
        escalationType: 1,
        escalationValues: [0, 10],
        needRemakeBill: true,
      },
    });
    expect(updAliases.status).toBe(200);

    const ldDetail3 = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(ldDetail3.status).toBe(200);
    const lc3 = ldDetail3.json.data.landlordContract;
    expect(lc3.advanceType).toBe('FIXED');
    expect(lc3.beforePostpone).toBe('FIXED');
    expect(lc3.advanceDays).toBe(3);
    expect(lc3.fixedDay).toBe(20);
    expect(lc3.escalationType).toBe(1);
    const pendingBills3 = lc3.bills.filter((b: { billStatus: string }) => b.billStatus === 'PENDING');
    const rentBills3 = pendingBills3.filter((b: { billTerm: string }) => b.billTerm !== '押金');
    // 独立押金单期初即到期，房租期仍按 FIXED 每月 20 日。
    expect(rentBills3[0].tradeDate).toBe('2026-01-20');
    expect(rentBills3[1].tradeDate).toBe('2026-04-20');
    // Year 2 +10% => 3300/mo * 3 = 9900
    expect(Number(rentBills3[4].receivableAmount)).toBe(9900);

    // 5c. needRemakeBill=false saves terms without regenerating existing PENDING bills
    const updNoRemake = await req('PATCH', `/api/v1/housings/${housingId}`, {
      token: adminToken,
      body: {
        version: ldDetail3.json.data.version,
        beforePostpone: 'ADVANCE',
        advanceDay: 2,
        freeRentType: 0,
        addType: 0,
        needRemakeBill: false,
      },
    });
    expect(updNoRemake.status).toBe(200);

    const ldDetail4 = await req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: adminToken });
    expect(ldDetail4.status).toBe(200);
    const lc4 = ldDetail4.json.data.landlordContract;
    expect(lc4.advanceType).toBe('ADVANCE');
    expect(lc4.advanceDays).toBe(2);
    expect(lc4.fixedDay).toBeNull();
    expect(lc4.freeRentType).toBe(0);
    expect(lc4.freeRentDays).toBe(0);
    expect(lc4.escalationType).toBe(0);
    const pendingBills4 = lc4.bills.filter((b: { billStatus: string }) => b.billStatus === 'PENDING');
    const rentBills4 = pendingBills4.filter((b: { billTerm: string }) => b.billTerm !== '押金');
    // Existing bills untouched（独立押金单也在，但期次账单 ids/日期不变）
    expect(rentBills4[0].id).toBe(rentBills3[0].id);
    expect(rentBills4[0].tradeDate).toBe('2026-01-20');
    expect(Number(rentBills4[4].receivableAmount)).toBe(9900);

    // 5d. Invalid boundary parameters -> 400
    const badInputs = [
      { version: ldDetail4.json.data.version, advanceType: 'FIXED', fixedDay: 32 },
      { version: ldDetail4.json.data.version, advanceDay: -1 },
      { version: ldDetail4.json.data.version, freeRentType: 9 },
      { version: ldDetail4.json.data.version, addType: 9 },
      { version: ldDetail4.json.data.version, beforePostpone: 'INVALID' },
    ];
    for (const body of badInputs) {
      const badRes = await req('PATCH', `/api/v1/housings/${housingId}`, { token: adminToken, body });
      expect(badRes.status).toBe(400);
    }

    // 5e. Core field RBAC enforcement on sub-fields
    const subRestUserId = randomUUID();
    const subRestMemberId = randomUUID();
    createdUserIds.push(subRestUserId);
    createdMemberIds.push(subRestMemberId);
    const subRestAcc = `subrest.m2.${Date.now()}@demo.local`;

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.businessRuleConfig.upsert({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: DEMO_IDS.companyAlpha,
            scopeType: 'COMPANY',
            scopeId: DEMO_IDS.companyAlpha,
            ruleDomain: 'CRM_PROTECT',
            ruleKey: 'RBAC_CORE_FIELDS_CONFIG',
          },
        },
        create: {
          companyId: DEMO_IDS.companyAlpha,
          scopeType: 'COMPANY',
          scopeId: DEMO_IDS.companyAlpha,
          ruleDomain: 'CRM_PROTECT',
          ruleKey: 'RBAC_CORE_FIELDS_CONFIG',
          rulePayload: {
            WHOLE: {
              landlordFields: { paymentMethod: true, totalFreeRentPeriod: true, escalationDetail: true },
              tenantFields: { cohabitants: true },
              creatorSelfBypass: false,
              salesmanSelfBypass: false,
              butlerSelfBypass: false,
            },
          } as never,
        },
        update: {
          rulePayload: {
            WHOLE: {
              landlordFields: { paymentMethod: true, totalFreeRentPeriod: true, escalationDetail: true },
              tenantFields: { cohabitants: true },
              creatorSelfBypass: false,
              salesmanSelfBypass: false,
              butlerSelfBypass: false,
            },
          } as never,
        },
      });
    });

    const subRestSlice = {
      landlordFields: { paymentMethod: false, totalFreeRentPeriod: false, escalationDetail: false },
      tenantFields: { cohabitants: true },
      creatorSelfBypass: false,
      salesmanSelfBypass: false,
      butlerSelfBypass: false,
    };
    const subPosRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `M2SUBREST-${Date.now().toString().slice(-6)}`,
        roleName: `M2子字段受限岗-${Date.now().toString().slice(-4)}`,
        dataRange: 'STORE',
        viewHousingDataMode: 1,
        authCodes: ['lease:housing:view', 'lease:housing:write', 'whole_look__housing_info'],
        fieldMaskingConfig: {
          viewTenantsHelperName: true,
          viewTenantsPhone: true,
          viewHouseJoePrice: true,
        },
        corePermissions: { WHOLE: subRestSlice, JOINT: subRestSlice, CENTRALIZED: subRestSlice },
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
    expect(subPosRes.status).toBe(201);
    createdPositionIds.push(subPosRes.json.data.id);

    await prisma.userAccount.create({
      data: {
        id: subRestUserId,
        username: subRestAcc,
        realName: 'M2子字段受限员',
        phoneEncrypted: 'enc-subrest',
        phoneHash: `subrest-hash-${subRestUserId}`,
        phoneMasked: '139****2222',
        passwordHash: hashPassword('DemoPass123!'),
        status: 'ACTIVE',
      },
    });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: subRestMemberId,
          companyId: DEMO_IDS.companyAlpha,
          userId: subRestUserId,
          displayName: 'M2子字段受限员',
          userNumber: `M2SR-${Date.now().toString().slice(-6)}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: DEMO_IDS.storePudong,
          positionId: subPosRes.json.data.id,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const subLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: subRestAcc, password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    expect(subLogin.status).toBe(200);
    const subToken = subLogin.json.data.tokens.accessToken as string;

    const denyFreeSub = await req('PATCH', `/api/v1/housings/${housingId}`, {
      token: subToken,
      body: { version: ldDetail4.json.data.version, freeRentDay: 5 },
    });
    expect(denyFreeSub.status).toBe(403);

    const denyEscSub = await req('PATCH', `/api/v1/housings/${housingId}`, {
      token: subToken,
      body: { version: ldDetail4.json.data.version, escalationValues: [0, 5] },
    });
    expect(denyEscSub.status).toBe(403);

    const denyPaySub = await req('PATCH', `/api/v1/housings/${housingId}`, {
      token: subToken,
      body: { version: ldDetail4.json.data.version, beforePostpone: 'POSTPONE' },
    });
    expect(denyPaySub.status).toBe(403);

    // 2 & 3. Tenant contract registration with useType & 2 cohabitants
    const regTenantRes = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: {
        roomId,
        housingId,
        businessType: 'WHOLE',
        tenantNature: 'PERSONAL',
        name: '同住补丁客',
        phone: '13966660001',
        useType: '办公',
        leaseStarttime: '2026-03-01',
        leaseEndtime: '2027-02-28',
        leasePrice: '4200.00',
        depositMoney: '4200.00',
        paymentMethod: 1,
        cohabitants: [
          {
            name: '同住一',
            phone: '13811112222',
            idType: 'ID_CARD',
            idNumber: '310115199001011234',
            checkTime: '2026-03-01',
            moveTime: '2026-09-01',
          },
          {
            name: '同住二',
            phone: '13799998888',
            idType: 'PASSPORT',
            idNumber: 'E12345678',
          },
        ],
      },
    });
    expect(regTenantRes.status).toBe(201);
    const tenantContractId = regTenantRes.json.data.id as string;
    createdContractIds.push(tenantContractId);

    const cDetail1 = await req('GET', `/api/v1/contracts/${tenantContractId}`, { token: adminToken });
    expect(cDetail1.status).toBe(200);
    expect(cDetail1.json.data.useType).toBe('办公');
    expect(cDetail1.json.data.cohabitants).toHaveLength(2);
    expect(cDetail1.json.data.cohabitants[0].phoneMasked).toBe('138****2222');
    expect(cDetail1.json.data.cohabitants[0].idNumberMasked).toBe('3101****1234');
    expect(cDetail1.json.data.cohabitants[1].phoneMasked).toBe('137****8888');
    expect(cDetail1.json.data.cohabitants[1].idNumberMasked).toBe('E123****5678');

    // 3a. Preserve masked fields via sourceIndex even when renaming + adding new cohabitant
    const updCohab1 = await req('PUT', `/api/v1/contracts/${tenantContractId}/tenant`, {
      token: adminToken,
      body: {
        version: cDetail1.json.data.version,
        useType: '商住',
        cohabitants: [
          { sourceIndex: 0, name: '同住一改名' },
          { sourceIndex: 1, name: '同住二', phone: '137****8888' }, // idempotent same mask
          { name: '新同住三', phone: '13612345678' },
        ],
      },
    });
    expect(updCohab1.status).toBe(200);
    expect(updCohab1.json.data.useType).toBe('商住');
    expect(updCohab1.json.data.cohabitants).toHaveLength(3);
    expect(updCohab1.json.data.cohabitants[0]).toMatchObject({
      name: '同住一改名',
      phoneMasked: '138****2222',
      idType: 'ID_CARD',
      idNumberMasked: '3101****1234',
      checkTime: '2026-03-01',
      moveTime: '2026-09-01',
    });
    expect(updCohab1.json.data.cohabitants[0]).not.toHaveProperty('sourceIndex');
    expect(updCohab1.json.data.cohabitants[0]).not.toHaveProperty('clearPhone');
    expect(updCohab1.json.data.cohabitants[0]).not.toHaveProperty('clearIdNumber');
    expect(updCohab1.json.data.cohabitants[1].phoneMasked).toBe('137****8888');
    expect(updCohab1.json.data.cohabitants[1].idNumberMasked).toBe('E123****5678');
    expect(updCohab1.json.data.cohabitants[2].phoneMasked).toBe('136****5678');
    expect(updCohab1.json.data.cohabitants[2].idNumberMasked).toBeNull();

    // 3b. Plaintext overwrite & explicit clear (clearPhone: true & idNumber: "") -> null, NEVER '****'
    const updCohab2 = await req('PATCH', `/api/v1/contracts/${tenantContractId}`, {
      token: adminToken,
      body: {
        version: updCohab1.json.data.version,
        useType: null,
        cohabitants: [
          { sourceIndex: 0, name: '同住一改名', clearPhone: true, idNumber: '' },
          { sourceIndex: 1, name: '同住二', phone: '13500001111', idNumber: '310115199505059876' },
        ],
      },
    });
    expect(updCohab2.status).toBe(200);
    expect(updCohab2.json.data.useType).toBeNull();
    expect(updCohab2.json.data.cohabitants[0].phoneMasked).toBeNull();
    expect(updCohab2.json.data.cohabitants[0].idNumberMasked).toBeNull();
    expect(updCohab2.json.data.cohabitants[1].phoneMasked).toBe('135****1111');
    expect(updCohab2.json.data.cohabitants[1].idNumberMasked).toBe('3101****9876');

    // 3c. Reject mismatched mask string, mask string without sourceIndex, out-of-range/float sourceIndex, and moveTime < checkTime
    const badCohabPayloads = [
      { version: updCohab2.json.data.version, cohabitants: [{ sourceIndex: 1, name: '同住二', phone: '135****9999' }] },
      { version: updCohab2.json.data.version, cohabitants: [{ name: '无索引掩码', phone: '135****1111' }] },
      { version: updCohab2.json.data.version, cohabitants: [{ sourceIndex: 99, name: '越界' }] },
      { version: updCohab2.json.data.version, cohabitants: [{ sourceIndex: -1, name: '负数' }] },
      { version: updCohab2.json.data.version, cohabitants: [{ sourceIndex: 1.5, name: '小数' }] },
      {
        version: updCohab2.json.data.version,
        cohabitants: [{ name: '日期倒挂', checkTime: '2026-05-01', moveTime: '2026-04-01' }],
      },
    ];
    for (const body of badCohabPayloads) {
      const res = await req('PUT', `/api/v1/contracts/${tenantContractId}/tenant`, { token: adminToken, body });
      expect(res.status).toBe(400);
    }

    // 3d. Deleting earlier entry WITHOUT sourceIndex must NOT inherit index 0's non-null masked fields
    const updKeepOne = await req('PUT', `/api/v1/contracts/${tenantContractId}/tenant`, {
      token: adminToken,
      body: {
        version: updCohab2.json.data.version,
        cohabitants: [{ sourceIndex: 1, name: '同住二' }],
      },
    });
    expect(updKeepOne.status).toBe(200);
    expect(updKeepOne.json.data.cohabitants[0].phoneMasked).toBe('135****1111');

    const updCohabNoIdx = await req('PUT', `/api/v1/contracts/${tenantContractId}/tenant`, {
      token: adminToken,
      body: {
        version: updKeepOne.json.data.version,
        cohabitants: [{ name: '新人无索引' }],
      },
    });
    expect(updCohabNoIdx.status).toBe(200);
    expect(updCohabNoIdx.json.data.cohabitants).toHaveLength(1);
    expect(updCohabNoIdx.json.data.cohabitants[0].phoneMasked).toBeNull();
    expect(updCohabNoIdx.json.data.cohabitants[0].idNumberMasked).toBeNull();
  });

  it('M2 Patch R2 (Defects 1-5 + Unchallenged Areas): strict validation, freeRentType 2/4, fixedDay, PERFECT/RBAC/channelDicId, settled bills & irregular lists', async () => {
    // 1. Zod Schema alignments (duplicate sourceIndex, numeric/string enums, nullable, fixedDay under non-FIXED)
    expect(
      UpdateTenantSchema.safeParse({
        version: 1,
        cohabitants: [
          { sourceIndex: 0, name: 'Clone1' },
          { sourceIndex: 0, name: 'Clone2' },
        ],
      }).success,
    ).toBe(false);

    expect(
      UpdateHousingLandlordSchema.safeParse({
        version: 1,
        beforePostpone: 1,
        advanceType: 3,
        advanceDays: null,
        externalPreFreeRentDays: null,
        freeDays: null,
        freeRentType: '2',
        addType: '1',
        escalationType: '3',
        paymentMethod: -1,
      }).success,
    ).toBe(true);
    expect(
      UpdateHousingLandlordSchema.safeParse({
        version: 1,
        beforePostpone: '2',
      }).success,
    ).toBe(true);
    expect(
      UpdateHousingLandlordSchema.safeParse({
        version: 1,
        beforePostpone: 'ADVANCE',
        fixedDay: 15,
      }).success,
    ).toBe(false);
    expect(
      UpdateHousingLandlordSchema.safeParse({
        version: 1,
        advanceType: 2,
        fixedDay: 10,
      }).success,
    ).toBe(false);

    // 2. Defect 1 (freeRentType = 4): externalPreFreeRentDays persisted on create, preserved on remake, null fallback in preview, no cross-type leak
    const h4Res = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        doorNumber: `R2F4-${Date.now().toString().slice(-4)}`,
        roomCount: 1,
        defaultPricingAmount: '4000.00',
        landlordNature: 'PERSONAL',
        landlordName: '前置免租房东',
        landlordPhone: '13822220004',
        hostingStartTime: '2026-01-01',
        hostingEndTime: '2026-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
        beforePostpone: 'ADVANCE',
        fixedDay: null,
        freeRentType: 4,
        externalPreFreeRentDays: 15,
      },
    });
    expect(h4Res.status).toBe(201);
    const h4Id = h4Res.json.data.id as string;
    const r4Id = h4Res.json.data.rooms[0].id as string;
    const c4Id = h4Res.json.data.landlordContractId as string;
    createdHousingIds.push(h4Id);
    createdRoomIds.push(r4Id);
    createdContractIds.push(c4Id);

    const h4Detail1 = await req('GET', `/api/v1/housings/${h4Id}/landlord-detail`, { token: adminToken });
    expect(h4Detail1.status).toBe(200);
    expect(h4Detail1.json.data.landlordContract.freeRentDays).toBe(15);
    expect(h4Detail1.json.data.landlordContract.freeRentConfig.externalPreFreeRentDays).toBe(15);
    expect(h4Detail1.json.data.landlordContract.rentStages[0].startDate).toBe('2026-01-16');

    const h4Update = await req('PUT', `/api/v1/housings/${h4Id}/landlord`, {
      token: adminToken,
      body: { version: h4Detail1.json.data.version, joePrice: '3500.00', needRemakeBill: true },
    });
    expect(h4Update.status).toBe(200);

    const h4Detail2 = await req('GET', `/api/v1/housings/${h4Id}/landlord-detail`, { token: adminToken });
    expect(h4Detail2.status).toBe(200);
    expect(h4Detail2.json.data.landlordContract.freeRentDays).toBe(15);
    expect(h4Detail2.json.data.landlordContract.freeRentConfig.externalPreFreeRentDays).toBe(15);
    expect(h4Detail2.json.data.landlordContract.rentStages[0].startDate).toBe('2026-01-16');

    // Legacy freeRentType=4 record without externalPreFreeRentDays in freeRentConfig safely falls back on remake
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.contractTreaty.update({
        where: { id: c4Id },
        data: {
          freeRentConfig: {
            freeRentYear: 0,
            freeRentMonth: 0,
            freeRentDay: 0,
            annualFreeRentDays: [],
            irregularFreeRentList: [],
          },
        },
      });
    });
    const h4LegacyUpdate = await req('PUT', `/api/v1/housings/${h4Id}/landlord`, {
      token: adminToken,
      body: { version: h4Detail2.json.data.version, joePrice: '3600.00', needRemakeBill: true },
    });
    expect(h4LegacyUpdate.status).toBe(200);
    const h4Detail3 = await req('GET', `/api/v1/housings/${h4Id}/landlord-detail`, { token: adminToken });
    expect(h4Detail3.json.data.landlordContract.rentStages[0].startDate).toBe('2026-01-16');
    expect(h4Detail3.json.data.landlordContract.freeRentConfig.externalPreFreeRentDays).toBe(15);

    // Preview with externalPreFreeRentDays: null must fall back to freeRentMonth=1 (30 days), NOT Number(null)=0
    const prevNullExt = await req('POST', '/api/v1/housings/expend-bill-preview', {
      token: adminToken,
      body: {
        trustType: 'LEASED_FROM_LANDLORD',
        hostingStartTime: '2026-01-01',
        hostingEndTime: '2026-12-31',
        joePrice: '3000.00',
        paymentMethod: 3,
        freeRentType: 4,
        externalPreFreeRentDays: null,
        freeRentMonth: 1,
      },
    });
    expect(prevNullExt.status).toBe(200);
    expect(prevNullExt.json.data.stages[0].startDate).toBe('2026-01-31');

    // 3. Defect 2 (freeRentType = 2): preserve annualFreeRentDays on unrelated update, recompute when Y/M/D changes or mode switches, and no leak into mode 4
    const h2Res = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        doorNumber: `R2F2-${Date.now().toString().slice(-4)}`,
        roomCount: 1,
        defaultPricingAmount: '4000.00',
        landlordNature: 'PERSONAL',
        landlordName: '分摊免租房东',
        landlordPhone: '13822220002',
        hostingStartTime: '2026-01-01',
        hostingEndTime: '2027-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
        freeRentType: 2,
        freeRentMonth: 1,
        annualFreeRentDays: [15, 15],
      },
    });
    expect(h2Res.status).toBe(201);
    const h2Id = h2Res.json.data.id as string;
    createdHousingIds.push(h2Id);
    createdRoomIds.push(h2Res.json.data.rooms[0].id);
    createdContractIds.push(h2Res.json.data.landlordContractId);

    const h2Detail1 = await req('GET', `/api/v1/housings/${h2Id}/landlord-detail`, { token: adminToken });
    // (a) Unrelated joePrice update keeps [15, 15]
    const h2KeepAnnual = await req('PUT', `/api/v1/housings/${h2Id}/landlord`, {
      token: adminToken,
      body: { version: h2Detail1.json.data.version, joePrice: '3200.00', needRemakeBill: true },
    });
    expect(h2KeepAnnual.status).toBe(200);
    const h2Detail2 = await req('GET', `/api/v1/housings/${h2Id}/landlord-detail`, { token: adminToken });
    expect(h2Detail2.json.data.landlordContract.freeRentConfig.annualFreeRentDays).toEqual([15, 15]);
    expect(h2Detail2.json.data.landlordContract.freeRentDays).toBe(30);

    // (b) Updating freeRentMonth=2 without annualFreeRentDays recomputes [30, 30] and freeRentDays=60
    const h2Recompute = await req('PUT', `/api/v1/housings/${h2Id}/landlord`, {
      token: adminToken,
      body: { version: h2Detail2.json.data.version, freeRentMonth: 2, needRemakeBill: true },
    });
    expect(h2Recompute.status).toBe(200);
    const h2Detail3 = await req('GET', `/api/v1/housings/${h2Id}/landlord-detail`, { token: adminToken });
    expect(h2Detail3.json.data.landlordContract.freeRentConfig.annualFreeRentDays).toEqual([30, 30]);
    expect(h2Detail3.json.data.landlordContract.freeRentDays).toBe(60);
    expect(h2Detail3.json.data.landlordContract.rentStages[0].freeRentDays).toBe(30);

    // (c) Switching 2 -> 4 must NOT inherit old freeRentDays=60
    const h2To4 = await req('PUT', `/api/v1/housings/${h2Id}/landlord`, {
      token: adminToken,
      body: { version: h2Detail3.json.data.version, freeRentType: 4, freeRentDay: 5, needRemakeBill: true },
    });
    expect(h2To4.status).toBe(200);
    const h2Detail4 = await req('GET', `/api/v1/housings/${h2Id}/landlord-detail`, { token: adminToken });
    expect(h2Detail4.json.data.landlordContract.freeRentDays).toBe(5);
    expect(h2Detail4.json.data.landlordContract.rentStages[0].startDate).toBe('2026-01-06');

    // (d) Switching 4 -> 2 with freeRentMonth=1 recomputes [15, 15]
    const h4To2 = await req('PUT', `/api/v1/housings/${h2Id}/landlord`, {
      token: adminToken,
      body: { version: h2Detail4.json.data.version, freeRentType: 2, freeRentMonth: 1, needRemakeBill: true },
    });
    expect(h4To2.status).toBe(200);
    const h2Detail5 = await req('GET', `/api/v1/housings/${h2Id}/landlord-detail`, { token: adminToken });
    expect(h2Detail5.json.data.landlordContract.freeRentConfig.annualFreeRentDays).toEqual([15, 15]);
    expect(h2Detail5.json.data.landlordContract.freeRentDays).toBe(30);

    // 4. Defect 4: fixedDay under ADVANCE/POSTPONE, boolean coercion, negative numbers & irregular lists (Area c)
    const badLandlordPayloads = [
      { version: h2Detail5.json.data.version, fixedDay: 25 },
      { version: h2Detail5.json.data.version, beforePostpone: 'ADVANCE', fixedDay: 99 },
      { version: h2Detail5.json.data.version, beforePostpone: 'ADVANCE', fixedDay: 15 },
      { version: h2Detail5.json.data.version, freeRentType: true },
      { version: h2Detail5.json.data.version, addType: false },
      { version: h2Detail5.json.data.version, advanceDay: true },
      { version: h2Detail5.json.data.version, freeRentType: 1, freeRentDay: -5 },
      { version: h2Detail5.json.data.version, freeRentType: 2, annualFreeRentDays: [-1, 5] },
      { version: h2Detail5.json.data.version, addType: 1, escalationValues: [0, true] },
      { version: h2Detail5.json.data.version, paymentMethod: true },
      { version: h2Detail5.json.data.version, paymentMethod: -2 },
      { version: h2Detail5.json.data.version, extendType: 2, extendLeaseDay: true },
      { version: h2Detail5.json.data.version, freeRentType: 3, irregularFreeRentList: 'not-array', needRemakeBill: false },
      {
        version: h2Detail5.json.data.version,
        freeRentType: 3,
        irregularFreeRentList: [{ startDate: '2026-02-30', endDate: '2026-03-01', freeRentDays: 5 }],
        needRemakeBill: false,
      },
      {
        version: h2Detail5.json.data.version,
        freeRentType: 3,
        irregularFreeRentList: [{ startDate: '2026-05-01', endDate: '2026-04-01', freeRentDays: 5 }],
        needRemakeBill: true,
      },
      {
        version: h2Detail5.json.data.version,
        freeRentType: 3,
        irregularFreeRentList: [{ startDate: '2026-03-01', endDate: '2026-03-10', freeRentDays: -1 }],
        needRemakeBill: false,
      },
      { version: h2Detail5.json.data.version, addType: 3, irregularIncreaseList: 'not-array', needRemakeBill: false },
      {
        version: h2Detail5.json.data.version,
        addType: 3,
        irregularIncreaseList: [{ startDate: 'bad-date', endDate: '2026-03-01', amount: '100' }],
        needRemakeBill: false,
      },
      {
        version: h2Detail5.json.data.version,
        addType: 3,
        irregularIncreaseList: [{ startDate: '2026-05-01', endDate: '2026-04-01', amount: '100' }],
        needRemakeBill: true,
      },
      {
        version: h2Detail5.json.data.version,
        addType: 3,
        irregularIncreaseList: [{ startDate: '2026-03-01', endDate: '2026-03-10', amount: -50 }],
        needRemakeBill: false,
      },
    ];
    for (const body of badLandlordPayloads) {
      const badRes = await req('PUT', `/api/v1/housings/${h2Id}/landlord`, { token: adminToken, body });
      expect(badRes.status).toBe(400);
    }

    // Valid fixedDay: null under ADVANCE succeeds
    const advNullFixed = await req('PUT', `/api/v1/housings/${h2Id}/landlord`, {
      token: adminToken,
      body: { version: h2Detail5.json.data.version, beforePostpone: 'ADVANCE', fixedDay: null },
    });
    expect(advNullFixed.status).toBe(200);

    // 5. Unchallenged Area (a): PERFECT locks joePrice:null & priceUnit; channelDicId persists; RBAC enforces priceUnit
    const v5 = advNullFixed.json.data.version as number;
    const perfNullPrice = await req('PUT', `/api/v1/housings/${h2Id}/landlord`, {
      token: adminToken,
      body: { mode: 'PERFECT', version: v5, joePrice: null },
    });
    expect(perfNullPrice.status).toBe(400);

    const perfPriceUnit = await req('PUT', `/api/v1/housings/${h2Id}/landlord`, {
      token: adminToken,
      body: { mode: 'PERFECT', version: v5, priceUnit: 'PER_DAY' },
    });
    expect(perfPriceUnit.status).toBe(400);

    const updChannel = await req('PUT', `/api/v1/housings/${h2Id}/landlord`, {
      token: adminToken,
      body: { version: v5, channelDicId: '58同城_r2' },
    });
    expect(updChannel.status).toBe(200);
    const h2AfterChannel = await req('GET', `/api/v1/housings/${h2Id}/landlord-detail`, { token: adminToken });
    expect(h2AfterChannel.json.data.channelDicId).toBe('58同城_r2');

    // Restricted position blocking purchasePrice must return 403 on priceUnit
    const priceRestUserId = randomUUID();
    const priceRestMemberId = randomUUID();
    createdUserIds.push(priceRestUserId);
    createdMemberIds.push(priceRestMemberId);
    const priceRestAcc = `pricerest.r2.${Date.now()}@demo.local`;
    const priceRestSlice = {
      landlordFields: { purchasePrice: false },
      tenantFields: { cohabitants: false },
      creatorSelfBypass: false,
      salesmanSelfBypass: false,
      butlerSelfBypass: false,
    };
    const priceRestPosRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `R2PREST-${Date.now().toString().slice(-6)}`,
        roleName: `R2价格与同住受限岗-${Date.now().toString().slice(-4)}`,
        dataRange: 'STORE',
        viewHousingDataMode: 1,
        authCodes: [
          'lease:housing:view',
          'lease:housing:write',
          'whole_look__housing_info',
          'whole_look_tenant_info',
          'contract:treaty:view',
        ],
        fieldMaskingConfig: { viewTenantsHelperName: true, viewTenantsPhone: true, viewHouseJoePrice: true },
        corePermissions: { WHOLE: priceRestSlice, JOINT: priceRestSlice, CENTRALIZED: priceRestSlice },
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
    expect(priceRestPosRes.status).toBe(201);
    createdPositionIds.push(priceRestPosRes.json.data.id);
    await prisma.userAccount.create({
      data: {
        id: priceRestUserId,
        username: priceRestAcc,
        realName: 'R2价格受限员',
        phoneEncrypted: 'enc-r2pr',
        phoneHash: `r2pr-hash-${priceRestUserId}`,
        phoneMasked: '139****3333',
        passwordHash: hashPassword('DemoPass123!'),
        status: 'ACTIVE',
      },
    });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: priceRestMemberId,
          companyId: DEMO_IDS.companyAlpha,
          userId: priceRestUserId,
          displayName: 'R2价格受限员',
          userNumber: `R2PR-${Date.now().toString().slice(-6)}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: DEMO_IDS.storePudong,
          positionId: priceRestPosRes.json.data.id,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const priceRestLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: priceRestAcc, password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    expect(priceRestLogin.status).toBe(200);
    const priceRestToken = priceRestLogin.json.data.tokens.accessToken as string;

    const denyPriceUnit = await req('PUT', `/api/v1/housings/${h2Id}/landlord`, {
      token: priceRestToken,
      body: { version: h2AfterChannel.json.data.version, priceUnit: 'PER_DAY' },
    });
    expect(denyPriceUnit.status).toBe(403);

    // 6. Unchallenged Area (b): SETTLED bill protection on period change & generatedBillId backfill on aligned remake
    const pendingBill = h4Detail3.json.data.landlordContract.bills.find(
      (b: { billStatus: string; billTerm: string }) => b.billStatus === 'PENDING' && b.billTerm === '第1期',
    );
    const settledBillId = pendingBill.id as string;
    const settledRecv = pendingBill.receivableAmount as string;
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.financeBill.update({
        where: { id: settledBillId },
        data: { billStatus: 'SETTLED', realAmount: settledRecv, debtAmount: '0.00' },
      });
    });

    // Changing paymentMethod 3 -> 1 with needRemakeBill=true must be blocked
    const blockPeriodShift = await req('PUT', `/api/v1/housings/${h4Id}/landlord`, {
      token: adminToken,
      body: { version: h4Detail3.json.data.version, paymentMethod: 1, needRemakeBill: true },
    });
    expect(blockPeriodShift.status).toBe(400);

    // Same paymentMethod & aligned dates with needRemakeBill=true succeeds and backfills generatedBillId on stage 1
    const alignedRemake = await req('PUT', `/api/v1/housings/${h4Id}/landlord`, {
      token: adminToken,
      body: { version: h4Detail3.json.data.version, depositMoney: '3000.00', needRemakeBill: true },
    });
    expect(alignedRemake.status).toBe(200);
    const h4DetailSettled = await req('GET', `/api/v1/housings/${h4Id}/landlord-detail`, { token: adminToken });
    expect(h4DetailSettled.json.data.landlordContract.rentStages[0].generatedBillId).toBe(settledBillId);

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.financeBill.update({
        where: { id: settledBillId },
        data: { billStatus: 'PARTIAL', realAmount: '1.00', debtAmount: '0.00' },
      });
    });
    const h4DetailPartialMis = await req('GET', `/api/v1/housings/${h4Id}/landlord-detail`, { token: adminToken });
    const partialMisRemake = await req('PUT', `/api/v1/housings/${h4Id}/landlord`, {
      token: adminToken,
      body: { version: h4DetailPartialMis.json.data.version, depositMoney: '3000.00', needRemakeBill: true },
    });
    expect(partialMisRemake.status).toBe(400);
    expect(partialMisRemake.json.error?.message).toContain('实收');

    // 7. Defects 3 & 5 + Unchallenged Area on Tenant Contract: useType, cohabitants array/date/duplicate sourceIndex, PERFECT & RBAC
    const t2Res = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: {
        roomId: r4Id,
        housingId: h4Id,
        businessType: 'WHOLE',
        tenantNature: 'PERSONAL',
        name: 'R2租客',
        phone: '13988887777',
        useType: '居住',
        leaseStarttime: '2026-03-01',
        leaseEndtime: '2026-12-31',
        leasePrice: '4000.00',
        depositMoney: '4000.00',
        paymentMethod: 1,
        cohabitants: [
          {
            name: '同住甲',
            phone: '13811112222',
            idNumber: '310115199001011234',
            checkTime: '2026-03-01',
            moveTime: '2026-09-01',
          },
        ],
      },
    });
    expect(t2Res.status).toBe(201);
    const t2Id = t2Res.json.data.id as string;
    createdContractIds.push(t2Id);
    const t2Detail1 = await req('GET', `/api/v1/contracts/${t2Id}`, { token: adminToken });
    let t2Ver = t2Detail1.json.data.version as number;

    const badTenantPayloads = [
      { version: t2Ver, useType: 123 },
      { version: t2Ver, useType: { a: 1 } },
      { version: t2Ver, useType: 'a'.repeat(33) },
      { version: t2Ver, cohabitants: 'not-array' },
      { version: t2Ver, cohabitants: 123 },
      { version: t2Ver, cohabitants: [{ name: 'BadDate', checkTime: 'not-a-date' }] },
      { version: t2Ver, cohabitants: [{ name: 'BadCalendar', checkTime: '2026-02-30' }] },
      { version: t2Ver, cohabitants: [{ name: 'NumDate', checkTime: 12345 }] },
      { version: t2Ver, cohabitants: [{ name: 'SlashDate', moveTime: '2026/05/01' }] },
      { version: t2Ver, cohabitants: [{ name: 'BoolDate', moveTime: true }] },
      {
        version: t2Ver,
        cohabitants: [
          { sourceIndex: 0, name: 'Clone1' },
          { sourceIndex: 0, name: 'Clone2' },
        ],
      },
    ];
    for (const body of badTenantPayloads) {
      const badRes = await req('PUT', `/api/v1/contracts/${t2Id}/tenant`, { token: adminToken, body });
      expect(badRes.status).toBe(400);
    }

    // Blank useType & blank cohabitant dates normalize to null
    const normTenantRes = await req('PUT', `/api/v1/contracts/${t2Id}/tenant`, {
      token: adminToken,
      body: {
        version: t2Ver,
        useType: '   ',
        cohabitants: [{ sourceIndex: 0, name: '同住甲', checkTime: '', moveTime: null }],
      },
    });
    expect(normTenantRes.status).toBe(200);
    expect(normTenantRes.json.data.useType).toBeNull();
    expect(normTenantRes.json.data.cohabitants[0].checkTime).toBeNull();
    expect(normTenantRes.json.data.cohabitants[0].moveTime).toBeNull();
    expect(normTenantRes.json.data.cohabitants[0].phoneMasked).toBe('138****2222');
    t2Ver = normTenantRes.json.data.version;

    // PERFECT mode allows updating useType & cohabitants (while still locking rentPrice)
    const perfLockPrice = await req('PUT', `/api/v1/contracts/${t2Id}/tenant`, {
      token: adminToken,
      body: { mode: 'PERFECT', version: t2Ver, rentPrice: '4500.00' },
    });
    expect(perfLockPrice.status).toBe(400);

    const perfAllowUseAndCohab = await req('PUT', `/api/v1/contracts/${t2Id}/tenant`, {
      token: adminToken,
      body: {
        mode: 'PERFECT',
        version: t2Ver,
        useType: '办公',
        cohabitants: [{ sourceIndex: 0, name: '同住甲', clearPhone: true }],
      },
    });
    expect(perfAllowUseAndCohab.status).toBe(200);
    expect(perfAllowUseAndCohab.json.data.useType).toBe('办公');
    expect(perfAllowUseAndCohab.json.data.cohabitants[0].phoneMasked).toBeNull();

    // Restricted position without cohabitants permission -> 403
    const denyCohabRbac = await req('PUT', `/api/v1/contracts/${t2Id}/tenant`, {
      token: priceRestToken,
      body: {
        version: perfAllowUseAndCohab.json.data.version,
        cohabitants: [{ sourceIndex: 0, name: '越权修改' }],
      },
    });
    expect(denyCohabRbac.status).toBe(403);
  });

  it('Tier 1 Iter 2 Security Hardening: masks helperName/counterpartyName on classic-bundle/detail and enforces scope & masking on /contracts/export', async () => {
    const stamp = Date.now().toString().slice(-6);
    const noPiiSlice = {
      landlordFields: {
        landlordName: false,
        landlordPhone: false,
        purchasePrice: false,
        houseDeposit: false,
      },
      tenantFields: {
        tenantName: false,
        tenantPhone: false,
        leasePrice: false,
        tenantDeposit: false,
        assistantName: false,
        tenantAddress: false,
      },
      creatorSelfBypass: false,
      salesmanSelfBypass: false,
      butlerSelfBypass: false,
    };

    const noPiiPosRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `NOPII-${stamp}`,
        roleName: `零PII验证岗位-${stamp}`,
        dataRange: 'STORE',
        viewHousingDataMode: 1,
        authCodes: [
          'lease:housing:view',
          'whole_look__housing_info',
          'whole_look_tenant_info',
          'contract:treaty:view',
        ],
        fieldMaskingConfig: {
          viewHouseJoePrice: false,
          viewTenantsPhone: false,
          viewTenantsName: false,
          viewIdCard: false,
          viewLeasePrice: false,
          viewTenantsDepositMoney: false,
          viewHouseDepositMoney: false,
          viewHouseName: false,
          viewHousePhone: false,
          viewTransferBank: false,
          viewAccountNumber: false,
          viewTransferAccounts: false,
          viewTenantsHelperName: false,
          viewTenantsSalesmanName: false,
          viewTenantsOtherPhone: false,
          viewIdAddress: false,
          viewPayInfo: false,
          viewCohabit: false,
          viewTenantsChannelDicName: false,
          viewTenantsContractNature: false,
          viewLeaseStarttime: false,
          viewLeaseEndtime: false,
          viewGiveDays: false,
        },
        corePermissions: { WHOLE: noPiiSlice, JOINT: noPiiSlice, CENTRALIZED: noPiiSlice },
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
    expect(noPiiPosRes.status).toBe(201);
    const noPiiPosId = noPiiPosRes.json.data.id as string;
    createdPositionIds.push(noPiiPosId);

    const noPiiUserId = randomUUID();
    const noPiiMemberId = randomUUID();
    createdUserIds.push(noPiiUserId);
    createdMemberIds.push(noPiiMemberId);
    const noPiiAcc = `nopii.${stamp}@demo.local`;

    await prisma.userAccount.create({
      data: {
        id: noPiiUserId,
        username: noPiiAcc,
        realName: '零PII测试员',
        phoneEncrypted: 'enc-nopii',
        phoneHash: `nopii-hash-${noPiiUserId}`,
        phoneMasked: '139****4444',
        passwordHash: hashPassword('DemoPass123!'),
        status: 'ACTIVE',
      },
    });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: noPiiMemberId,
          companyId: DEMO_IDS.companyAlpha,
          userId: noPiiUserId,
          displayName: '零PII测试员',
          userNumber: `NP-${stamp}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: DEMO_IDS.storePudong,
          positionId: noPiiPosId,
          employmentStatus: 'ACTIVE',
        },
      });
    });

    const noPiiLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: noPiiAcc, password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    expect(noPiiLogin.status).toBe(200);
    const noPiiToken = noPiiLogin.json.data.tokens.accessToken as string;

    // 1. Create centralized housing in storePudong with landlord + helper + tenant contract
    const centCode = `SEC-JZ-${stamp}`;
    const centH = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'CENTRALIZED',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: centCode,
        doorNumber: `JZ-${stamp}`,
        floorNumber: 8,
        salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
        helperMemberId: DEMO_IDS.memberAlphaMgr,
        landlordNature: 'PERSONAL',
        landlordName: '陈房东秘',
        landlordPhone: '13812345678',
        hostingStartTime: '2026-12-01',
        hostingEndTime: '2028-11-30',
        joePrice: '4200.00',
        depositMoney: '4200.00',
        paymentMethod: 1,
        roomTypes: [
          {
            roomTypeName: '秘境南向一居',
            pricingAmount: '4800.00',
            insideAreaSqm: '35.50',
            roomNumbers: ['801'],
          },
        ],
      },
    });
    expect(centH.status).toBe(201);
    const centHousingId = centH.json.data.id as string;
    const centRoomId = centH.json.data.rooms[0].id as string;
    const centLcId = centH.json.data.landlordContractId as string;
    createdHousingIds.push(centHousingId);
    createdRoomIds.push(centRoomId);
    createdContractIds.push(centLcId);

    // Patch room attributes & room helper
    const patchRoomRes = await req('PATCH', `/api/v1/rooms/${centRoomId}`, {
      token: adminToken,
      body: {
        orientation: '朝南',
        floorNumber: 8,
        version: centH.json.data.rooms[0].version ?? 1,
      },
    });
    expect(patchRoomRes.status).toBe(200);

    const patchRoomStaffRes = await req('PATCH', `/api/v1/rooms/${centRoomId}/staff`, {
      token: adminToken,
      body: {
        helperMemberId: DEMO_IDS.memberAlphaMgr,
      },
    });
    expect(patchRoomStaffRes.status).toBe(200);

    // Register tenant contract with helper
    const tenantRes = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: {
        roomId: centRoomId,
        housingId: centHousingId,
        businessType: 'CENTRALIZED',
        tenantNature: 'PERSONAL',
        name: '林租客秘',
        phone: '13912349999',
        leaseStarttime: '2026-12-05',
        leaseEndtime: '2027-12-04',
        leasePrice: '4800.00',
        depositMoney: '4800.00',
        paymentMethod: 1,
        salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
        helperMemberId: DEMO_IDS.memberAlphaMgr,
      },
    });
    expect(tenantRes.status).toBe(201);
    createdContractIds.push(tenantRes.json.data.id as string);

    // Verify classic-bundle, housing detail & room detail under zero-PII account
    const [bundleRes, housingDetailRes, roomDetailRes] = await Promise.all([
      req('GET', `/api/v1/housings/${centHousingId}/classic-bundle`, { token: noPiiToken }),
      req('GET', `/api/v1/housings/${centHousingId}`, { token: noPiiToken }),
      req('GET', `/api/v1/rooms/${centRoomId}`, { token: noPiiToken }),
    ]);

    expect(bundleRes.status).toBe(200);
    const bundle = bundleRes.json.data;
    expect(bundle.housing.landlordName).toContain('*');
    expect(bundle.housing.landlordName).not.toBe('陈房东秘');
    expect(bundle.housing.helperName).toContain('*');
    expect(bundle.housing.helperName).not.toBe('徐汇示例店长');
    expect(bundle.housing.ownerFloorPrice).toBeNull();
    expect(bundle.performanceSummary.takeover.helperName).toContain('*');
    expect(bundle.performanceSummary.takeover.helperName).not.toBe('徐汇示例店长');
    expect(bundle.performanceSummary.takeoverAmount).toBe('***');
    expect(bundle.rooms[0].helperName).toContain('*');
    expect(bundle.rooms[0].helperName).not.toBe('徐汇示例店长');
    expect(bundle.rooms[0].ownerFloorPrice).toBeNull();
    expect(bundle.rooms[0].roomTypeName).toBe('秘境南向一居');
    expect(bundle.rooms[0].insideAreaSqm).toBe('35.50');
    expect(bundle.rooms[0].floorNumber).toBe(8);
    expect(bundle.rooms[0].orientation).toBe('朝南');
    expect(bundle.landlordContracts[0].counterpartyName).toContain('*');
    expect(bundle.landlordContracts[0].counterpartyName).not.toBe('陈房东秘');
    expect(bundle.landlordContracts[0].rentPrice).toBe('***');
    expect(bundle.tenantContracts[0].counterpartyName).toContain('*');
    expect(bundle.tenantContracts[0].counterpartyName).not.toBe('林租客秘');
    expect(bundle.tenantContracts[0].rentPrice).toBe('***');

    expect(housingDetailRes.status).toBe(200);
    expect(housingDetailRes.json.data.helperName).toContain('*');
    expect(housingDetailRes.json.data.helperName).not.toBe('徐汇示例店长');
    expect(housingDetailRes.json.data.rooms[0].helperName).toContain('*');

    expect(roomDetailRes.status).toBe(200);
    expect(roomDetailRes.json.data.housingHelperName).toContain('*');
    expect(roomDetailRes.json.data.housingHelperName).not.toBe('徐汇示例店长');
    expect(roomDetailRes.json.data.helperName).toContain('*');

    // Verify zero-PII export masks sensitive fields on /contracts/export
    const noPiiExportRes = await app.inject({
      method: 'GET',
      url: `/api/v1/contracts/export?rentType=LANDLORD_PAYABLE&keyword=${encodeURIComponent(centCode)}`,
      headers: { authorization: `Bearer ${noPiiToken}` },
    });
    expect(noPiiExportRes.statusCode).toBe(200);
    const noPiiWb = XLSX.read(noPiiExportRes.rawPayload, { type: 'buffer' });
    const noPiiRows = XLSX.utils.sheet_to_json<Array<string | number>>(
      noPiiWb.Sheets[noPiiWb.SheetNames[0]!]!,
      { header: 1 },
    );
    expect(noPiiRows.length).toBe(2);
    expect(String(noPiiRows[1]![6])).toContain('*');
    expect(noPiiRows[1]![6]).not.toBe('陈房东秘');
    expect(noPiiRows[1]![7]).toBe('***********');
    expect(noPiiRows[1]![9]).toBe('***');
    expect(noPiiRows[1]![10]).toBe('***');

    // 2. Cross-store frozen housing in storeXuhui must NOT be exported by restricted storePudong agent@demo.local
    const xhCode = `SEC-XF-${stamp}`;
    const xhH = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storeXuhui,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: xhCode,
        doorNumber: `XF-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3600.00',
        landlordNature: 'PERSONAL',
        landlordName: '徐汇冻结房东',
        landlordPhone: '13800007788',
        hostingStartTime: '2026-12-01',
        hostingEndTime: '2028-11-30',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 1,
      },
    });
    expect(xhH.status).toBe(201);
    const xhHousingId = xhH.json.data.id as string;
    const xhRoomId = xhH.json.data.rooms[0].id as string;
    createdHousingIds.push(xhHousingId);
    createdRoomIds.push(xhRoomId);
    createdContractIds.push(xhH.json.data.landlordContractId as string);

    const freezeRes = await req('POST', `/api/v1/rooms/${xhRoomId}/operational-flags`, {
      token: adminToken,
      body: { isFrozen: true, version: xhH.json.data.rooms[0].version ?? 1 },
    });
    expect(freezeRes.status).toBe(200);

    const agentListRes = await req(
      'GET',
      `/api/v1/contracts?rentType=LANDLORD_PAYABLE&keyword=${encodeURIComponent(xhCode)}`,
      { token: agentToken },
    );
    expect(agentListRes.status).toBe(200);
    expect(agentListRes.json.data).toHaveLength(0);

    const agentExportRes = await app.inject({
      method: 'GET',
      url: `/api/v1/contracts/export?rentType=LANDLORD_PAYABLE&keyword=${encodeURIComponent(xhCode)}`,
      headers: { authorization: `Bearer ${agentToken}` },
    });
    expect(agentExportRes.statusCode).toBe(200);
    const agentWb = XLSX.read(agentExportRes.rawPayload, { type: 'buffer' });
    const agentRows = XLSX.utils.sheet_to_json<Array<string | number>>(
      agentWb.Sheets[agentWb.SheetNames[0]!]!,
      { header: 1 },
    );
    expect(agentRows.length).toBe(1);
  });

  it('Tier 1 Iter 3 Security Hardening: masks rooms/:id activeContract, rooms/:id/profile sublists & landlordContract, and housings helperName under STRICT_NOPII and MASKONLY_NOPII', async () => {
    const stamp = Date.now().toString().slice(-6);
    const allFalseMasking = {
      viewHouseJoePrice: false,
      viewTenantsPhone: false,
      viewTenantsName: false,
      viewIdCard: false,
      viewLeasePrice: false,
      viewTenantsDepositMoney: false,
      viewHouseDepositMoney: false,
      viewHouseName: false,
      viewHousePhone: false,
      viewTransferBank: false,
      viewAccountNumber: false,
      viewTransferAccounts: false,
      viewTenantsHelperName: false,
      viewTenantsSalesmanName: false,
      viewTenantsOtherPhone: false,
      viewIdAddress: false,
      viewPayInfo: false,
      viewCohabit: false,
      viewTenantsChannelDicName: false,
      viewTenantsContractNature: false,
      viewLeaseStarttime: false,
      viewLeaseEndtime: false,
      viewGiveDays: false,
    };
    const makeCoreSlice = (val: boolean) => ({
      landlordFields: {
        landlordName: val,
        landlordPhone: val,
        purchasePrice: val,
        houseDeposit: val,
      },
      tenantFields: {
        tenantName: val,
        tenantPhone: val,
        leasePrice: val,
        tenantDeposit: val,
        assistantName: val,
        otherPhone: val,
        tenantAddress: val,
      },
      creatorSelfBypass: val,
      salesmanSelfBypass: val,
      butlerSelfBypass: val,
    });
    const storeScopePolicy = {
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
    };

    const createZeroPiiAccount = async (tag: string, coreAllTrue: boolean) => {
      const slice = makeCoreSlice(coreAllTrue);
      const posRes = await req('POST', '/api/v1/rbac/positions', {
        token: adminToken,
        body: {
          roleCode: `${tag}-${stamp}`,
          roleName: `${tag}岗位-${stamp}`,
          dataRange: 'STORE',
          viewHousingDataMode: 1,
          authCodes: [
            'lease:housing:view',
            'whole_look__housing_info',
            'whole_look_tenant_info',
            'contract:treaty:view',
          ],
          fieldMaskingConfig: allFalseMasking,
          corePermissions: { WHOLE: slice, JOINT: slice, CENTRALIZED: slice },
          visibleRangePolicy: storeScopePolicy,
        },
      });
      expect(posRes.status).toBe(201);
      const posId = posRes.json.data.id as string;
      createdPositionIds.push(posId);

      const userId = randomUUID();
      const memberId = randomUUID();
      createdUserIds.push(userId);
      createdMemberIds.push(memberId);
      const acc = `${tag.toLowerCase()}.${stamp}@demo.local`;

      await prisma.userAccount.create({
        data: {
          id: userId,
          username: acc,
          realName: `${tag}测试员`,
          phoneEncrypted: `enc-${tag}-${userId}`,
          phoneHash: `${tag}-hash-${userId}`,
          phoneMasked: '139****5555',
          passwordHash: hashPassword('DemoPass123!'),
          status: 'ACTIVE',
        },
      });
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.companyMember.create({
          data: {
            id: memberId,
            companyId: DEMO_IDS.companyAlpha,
            userId,
            displayName: `${tag}测试员`,
            userNumber: `${tag.slice(0, 4)}-${stamp}`,
            departmentId: DEMO_IDS.deptAlphaPudong,
            storeId: DEMO_IDS.storePudong,
            positionId: posId,
            employmentStatus: 'ACTIVE',
          },
        });
      });

      const loginRes = await req('POST', '/api/v1/auth/login', {
        body: { account: acc, password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
      });
      expect(loginRes.status).toBe(200);
      return loginRes.json.data.tokens.accessToken as string;
    };

    const [strictToken, maskOnlyToken] = await Promise.all([
      createZeroPiiAccount('STRICT_NP', false),
      createZeroPiiAccount('MASKONLY_NP', true),
    ]);

    // 1. Create centralized housing in storePudong with landlord + helper
    const centCode = `SEC3-JZ-${stamp}`;
    const centH = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'CENTRALIZED',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: centCode,
        doorNumber: `JZ3-${stamp}`,
        floorNumber: 9,
        salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
        helperMemberId: DEMO_IDS.memberAlphaMgr,
        landlordNature: 'PERSONAL',
        landlordName: '周房东三密',
        landlordPhone: '13855556666',
        hostingStartTime: '2026-12-01',
        hostingEndTime: '2028-11-30',
        joePrice: '4300.00',
        depositMoney: '4300.00',
        paymentMethod: 1,
        roomTypes: [
          {
            roomTypeName: '三密南向套房',
            pricingAmount: '4900.00',
            insideAreaSqm: '38.20',
            roomNumbers: ['901'],
          },
        ],
      },
    });
    expect(centH.status).toBe(201);
    const housingId = centH.json.data.id as string;
    const roomId = centH.json.data.rooms[0].id as string;
    const lcId = centH.json.data.landlordContractId as string;
    createdHousingIds.push(housingId);
    createdRoomIds.push(roomId);
    createdContractIds.push(lcId);

    const patchStaffRes = await req('PATCH', `/api/v1/rooms/${roomId}/staff`, {
      token: adminToken,
      body: { helperMemberId: DEMO_IDS.memberAlphaMgr },
    });
    expect(patchStaffRes.status).toBe(200);

    // 本用例显式打开租客审核，其他用例继续使用新公司默认配置。
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.businessRuleConfig.updateMany({
        where: { ruleDomain: 'AUDIT_GATE', scopeType: 'COMPANY', ruleKey: 'contract_gates' },
        data: { rulePayload: { tenantsBefore: true, tenantsAfter: true, housingBefore: false, housingAfter: false } },
      });
    });
    const createTenantRes = await req('POST', '/api/v1/contracts', {
      token: adminToken,
      body: {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'CENTRALIZED',
        contractType: 'PAPER_ARCHIVE',
        housingId,
        roomId,
        counterpartyName: '钱租客三密',
        counterpartyPhone: '13966667777',
        otherPhone: '13988889999',
        idAddress: '上海市浦东新区绝密大道99号',
        contractStart: '2026-12-05',
        contractEnd: '2027-12-04',
        rentPrice: '4900.00',
        depositMoney: '4900.00',
        paymentMethodCode: 'monthly',
        salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
        helperMemberId: DEMO_IDS.memberAlphaMgr,
      },
    });
    expect(createTenantRes.status).toBe(201);
    const tcId = createTenantRes.json.data.id as string;
    createdContractIds.push(tcId);

    expect(createTenantRes.json.data).toMatchObject({
      lifecycleVersion: 2, contractStatus: 'PENDING_BEFORE_AUDIT', tabStatus: '待签字',
      displayBadge: '租前审核中', allowedActions: { sign: false, checkout: true, exchange: true, renew: true },
    });
    const beforeApprovals = await req('GET', '/api/v1/approvals?bizScene=TENANT_BEFORE_SIGN&auditStatus=PENDING&pageSize=100', {
      token: adminToken,
    });
    const beforeSign = (beforeApprovals.json.data as Array<{ id: string; bizEntityId: string; version: number }>)
      .find((row) => row.bizEntityId === tcId);
    expect(beforeSign).toBeDefined();
    createdApprovalIds.push(beforeSign!.id);
    const approveBefore = await req('POST', `/api/v1/approvals/${beforeSign!.id}/decision`, {
      token: adminToken,
      body: { decision: 'APPROVE', comment: '测试租前审核通过', version: beforeSign!.version },
    });
    expect(approveBefore.status).toBe(200);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.businessRuleConfig.updateMany({
        where: { ruleDomain: 'AUDIT_GATE', scopeType: 'COMPANY', ruleKey: 'contract_gates' },
        data: { rulePayload: { tenantsBefore: false, tenantsAfter: true } },
      });
    });

    const signRes = await req('POST', `/api/v1/contracts/${tcId}/sign`, {
      token: adminToken,
      body: { signMode: 'PAPER_UPLOAD', paperFileUrls: [] },
    });
    expect(signRes.status).toBe(200);
    expect(signRes.json.data).toMatchObject({
      contractStatus: 'PENDING_AFTER_AUDIT', tabStatus: '在租中', displayBadge: '租后审核中',
      allowedActions: { checkout: true, exchange: true, renew: true },
    });

    // Check activeContract masking while the signed contract (with otherPhoneMasked + idAddress + helper) is attached
    const adminSignedRoomRes = await req('GET', `/api/v1/rooms/${roomId}`, { token: adminToken });
    expect(adminSignedRoomRes.status).toBe(200);
    expect(adminSignedRoomRes.json.data).toMatchObject({ leaseState: 'LEASED', activeContract: { id: tcId } });
    expect(adminSignedRoomRes.json.data.activeContract.counterpartyName).toBe('钱租客三密');
    expect(adminSignedRoomRes.json.data.activeContract.otherPhoneMasked).toBe('139****9999');
    expect(adminSignedRoomRes.json.data.activeContract.idAddress).toBe('上海市浦东新区绝密大道99号');
    expect(adminSignedRoomRes.json.data.activeContract.helperName).toBe('徐汇示例店长');

    for (const [label, tok] of [
      ['STRICT_NOPII_SIGNED', strictToken],
      ['MASKONLY_NOPII_SIGNED', maskOnlyToken],
    ] as const) {
      const signedRoomRes = await req('GET', `/api/v1/rooms/${roomId}`, { token: tok });
      expect(signedRoomRes.status, label).toBe(200);
      const ac = signedRoomRes.json.data.activeContract;
      expect(ac).toBeTruthy();
      expect(ac.counterpartyName).toContain('*');
      expect(ac.counterpartyName).not.toBe('钱租客三密');
      expect(ac.counterpartyPhoneMasked).toBeNull();
      expect(ac.otherPhoneMasked).toBeNull();
      expect(ac.idAddress).toBeNull();
      expect(ac.helperName).toContain('*');
      expect(ac.helperName).not.toBe('徐汇示例店长');
    }

    const pendingApprovals = await req(
      'GET',
      '/api/v1/approvals?bizScene=TENANT_AFTER_SIGN&auditStatus=PENDING&pageSize=100',
      { token: adminToken },
    );
    expect(pendingApprovals.status).toBe(200);
    const afterSign = (pendingApprovals.json.data as Array<{ id: string; bizEntityId: string; version: number }>).find(
      (row) => row.bizEntityId === tcId,
    );
    expect(afterSign).toBeTruthy();
    createdApprovalIds.push(afterSign!.id);
    expect(afterSign).toHaveProperty('payloadSnapshot');
    expect(afterSign).not.toHaveProperty('payloadSnapshot.depositMoney');
    const afterSignDetail = await req('GET', `/api/v1/approvals/${afterSign!.id}`, { token: adminToken });
    expect(afterSignDetail.status).toBe(200);
    expect(afterSignDetail.json.data).toHaveProperty('payloadSnapshot');
    expect(afterSignDetail.json.data).not.toHaveProperty('payloadSnapshot.depositMoney');
    const approveAfterSign = await req('POST', `/api/v1/approvals/${afterSign!.id}/decision`, {
      token: adminToken,
      body: { decision: 'APPROVE', comment: '签后复核通过，进入在租中', version: afterSign!.version },
    });
    expect(approveAfterSign.status).toBe(200);
    const activeContract = await req('GET', `/api/v1/contracts/${tcId}`, { token: adminToken });
    expect(activeContract.status).toBe(200);
    expect(activeContract.json.data.contractStatus).toBe('ACTIVE');

    await restoreSnapshottedRules();

    const renewRes = await req('POST', `/api/v1/contracts/${tcId}/renew`, {
      token: adminToken,
      body: {
        newContractEnd: '2028-12-04',
        newRentPrice: '5100.00',
        newDepositMoney: '5100.00',
        paymentMethodCode: 'monthly',
        freeRentDays: 0,
        version: activeContract.json.data.version,
      },
    });
    expect(renewRes.status).toBe(201);
    expect(renewRes.json.data.lifecycleVersion).toBe(2);
    createdContractIds.push(renewRes.json.data.id as string);

    // 3. Create OTHER_INCOME_EXPEND (settled immediately to generate financeFlow) & DEPOSIT_EARNEST bills
    const feeSubject = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.feeSubject.findFirst({ where: { isActive: true }, select: { id: true } }),
    );
    expect(feeSubject?.id).toBeTruthy();

    const otherBillRes = await req('POST', '/api/v1/finance/bills', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        housingId,
        roomId,
        tradeDirection: 'RECEIVABLE',
        sourceType: 'OTHER_INCOME_EXPEND',
        counterpartyType: 'TENANT',
        counterpartyName: '赵杂费三密',
        tradeDate: '2026-12-10',
        settleImmediately: true,
        paymentMethodCode: 'wechat_pay',
        items: [
          {
            feeSubjectId: feeSubject!.id,
            itemTradeDate: '2026-12-10',
            amount: '150.00',
            couponMoney: '0.00',
            earnestMoney: '0.00',
            discountMoney: '0.00',
            rentFreeMoney: '0.00',
            lateMoney: '0.00',
            costBearingParty: 'TENANT',
            remark: '三密杂费',
          },
        ],
      },
    });
    expect(otherBillRes.status).toBe(201);

    const earnestBillRes = await req('POST', '/api/v1/finance/bills', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        housingId,
        roomId,
        tradeDirection: 'RECEIVABLE',
        sourceType: 'DEPOSIT_EARNEST',
        counterpartyType: 'TENANT',
        counterpartyName: '孙定金三密',
        tradeDate: '2026-12-01',
        items: [
          {
            feeSubjectId: feeSubject!.id,
            itemTradeDate: '2026-12-01',
            amount: '1000.00',
            couponMoney: '0.00',
            earnestMoney: '0.00',
            discountMoney: '0.00',
            rentFreeMoney: '0.00',
            lateMoney: '0.00',
            costBearingParty: 'TENANT',
            remark: '三密定金',
          },
        ],
      },
    });
    expect(earnestBillRes.status).toBe(201);

    // 4. Verify admin still sees plaintext on renewed activeContract & profile
    const adminRoomRes = await req('GET', `/api/v1/rooms/${roomId}`, { token: adminToken });
    expect(adminRoomRes.status).toBe(200);
    expect(adminRoomRes.json.data.activeContract.counterpartyName).toBe('钱租客三密');

    // 5. Verify both STRICT_NOPII and MASKONLY_NOPII mask all sensitive fields across rooms/:id, rooms/:id/profile & housings
    for (const [label, tok] of [
      ['STRICT_NOPII', strictToken],
      ['MASKONLY_NOPII', maskOnlyToken],
    ] as const) {
      const [roomRes, profileRes, housingsRes] = await Promise.all([
        req('GET', `/api/v1/rooms/${roomId}`, { token: tok }),
        req('GET', `/api/v1/rooms/${roomId}/profile`, { token: tok }),
        req('GET', '/api/v1/housings?businessType=CENTRALIZED&pageSize=50', { token: tok }),
      ]);

      expect(roomRes.status, `${label} rooms/:id`).toBe(200);
      const rData = roomRes.json.data;
      expect(rData.activeContract).toBeTruthy();
      expect(rData.activeContract.counterpartyName).toContain('*');
      expect(rData.activeContract.counterpartyName).not.toBe('钱租客三密');
      expect(rData.activeContract.counterpartyPhoneMasked).toBeNull();
      expect(rData.activeContract.otherPhoneMasked).toBeNull();
      expect(rData.activeContract.idAddress).toBeNull();
      expect(rData.activeTenantNameMasked).toContain('*');
      expect(rData.activeTenantNameMasked).not.toBe('钱租客三密');
      expect(rData.activeTenantPhoneMasked).toBeNull();
      expect(rData.earnestSummary.latestCounterpartyName).toContain('*');
      expect(rData.earnestSummary.latestCounterpartyName).not.toBe('孙定金三密');

      expect(profileRes.status, `${label} rooms/:id/profile`).toBe(200);
      const prof = profileRes.json.data;
      expect(prof.room.activeTenantNameMasked).toContain('*');
      expect(prof.room.activeTenantNameMasked).not.toBe('钱租客三密');
      expect(prof.room.activeTenantPhoneMasked).toBeNull();

      expect(prof.contracts.length).toBeGreaterThanOrEqual(2);
      for (const c of prof.contracts) {
        expect(c.counterpartyName).toContain('*');
        expect(c.counterpartyName).not.toBe('钱租客三密');
        expect(c.counterpartyName).not.toBe('周房东三密');
        expect(c.counterpartyPhoneMasked).toBeNull();
        expect(c.rentPrice).toBe('***');
        expect(c.depositMoney).toBe('***');
      }
      expect(prof.renewalRecords.length).toBeGreaterThanOrEqual(1);
      for (const rr of prof.renewalRecords) {
        expect(rr.counterpartyName).toContain('*');
        expect(rr.counterpartyName).not.toBe('钱租客三密');
        expect(rr.counterpartyPhoneMasked).toBeNull();
        expect(rr.rentPrice).toBe('***');
        expect(rr.depositMoney).toBe('***');
      }

      expect(prof.depositBills.length).toBeGreaterThanOrEqual(1);
      for (const db of prof.depositBills) {
        expect(db.counterpartyName).toContain('*');
        expect(db.counterpartyName).not.toBe('孙定金三密');
      }
      expect(prof.otherPlans.length).toBeGreaterThanOrEqual(1);
      for (const op of prof.otherPlans) {
        expect(op.counterpartyName).toContain('*');
        expect(op.counterpartyName).not.toBe('赵杂费三密');
      }
      expect(prof.tenantBills.length).toBeGreaterThanOrEqual(1);
      for (const tb of prof.tenantBills) {
        expect(tb.counterpartyName).toContain('*');
        expect(tb.counterpartyName).not.toBe('钱租客三密');
        expect(tb.counterpartyName).not.toBe('孙定金三密');
      }
      expect(prof.financeFlows.length).toBeGreaterThanOrEqual(1);
      for (const ff of prof.financeFlows) {
        expect(ff.counterpartyName).toContain('*');
        expect(ff.counterpartyName).not.toBe('赵杂费三密');
      }

      expect(prof.landlordInfo.ownerFloorPrice).toBeNull();
      expect(prof.landlordInfo.landlordContract).toBeTruthy();
      expect(prof.landlordInfo.landlordContract.counterpartyName).toContain('*');
      expect(prof.landlordInfo.landlordContract.counterpartyName).not.toBe('周房东三密');
      expect(prof.landlordInfo.landlordContract.counterpartyPhoneMasked).toBeNull();
      expect(prof.landlordInfo.landlordContract.rentPrice).toBe('***');
      expect(prof.landlordInfo.landlordContract.depositMoney).toBe('***');

      expect(housingsRes.status, `${label} housings`).toBe(200);
      const targetH = housingsRes.json.data.find((h: { id: string }) => h.id === housingId);
      expect(targetH).toBeTruthy();
      expect(targetH.helperName).toContain('*');
      expect(targetH.helperName).not.toBe('徐汇示例店长');
      expect(targetH.ownerFloorPrice).toBeNull();
    }
  });

  it('Tier 3 Iter 2 regression: signContract/updateTenantContract clear Room.helperMemberId without altering Housing, preview-bills returns 400 VALIDATION_ERROR on invalid dates/costMethod, and PUT /tenant validates hostingEndTime', async () => {
    const hRes = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `M2-T3FIX-${Date.now()}`,
        doorNumber: `T3F-${Date.now().toString().slice(-4)}`,
        roomCount: 1,
        defaultPricingAmount: '3800.00',
        landlordNature: 'PERSONAL',
        landlordName: '角色防泄漏房东',
        landlordPhone: '13811119999',
        salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
        helperMemberId: DEMO_IDS.memberAlphaMgr,
        hostingStartTime: '2026-12-01',
        hostingEndTime: '2029-11-30',
        limitYear: 3,
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
      },
    });
    expect(hRes.status).toBe(201);
    const housingId = hRes.json.data.id as string;
    const roomId = hRes.json.data.rooms[0].id as string;
    const landlordContractId = hRes.json.data.landlordContractId as string;
    createdHousingIds.push(housingId);
    createdRoomIds.push(roomId);
    if (landlordContractId) createdContractIds.push(landlordContractId);

    // 1. preview-bills with 6-month lease + costMethod=15 (alignLandlord=false) -> 400 VALIDATION_ERROR (never 500)
    const badFeePrev = await req('POST', '/api/v1/contracts/preview-bills', {
      token: adminToken,
      body: {
        housingId,
        roomId,
        rentType: 'TENANT_RECEIVABLE',
        leaseStarttime: '2026-12-10',
        leaseEndtime: '2027-06-09',
        limitYear: 0,
        limitMonth: 6,
        limitDay: 0,
        leasePrice: '3800.00',
        depositMoney: '3800.00',
        paymentMethod: 1,
        alignLandlord: false,
        otherFees: [{ costName: '年付服务费', costMethod: 15, costMoney: '600.00' }],
      },
    });
    expect(badFeePrev.status).toBe(400);
    expect(badFeePrev.json.error?.code).toBe('VALIDATION_ERROR');

    // 2. preview-bills with leaseEndtime < leaseStarttime -> 400 VALIDATION_ERROR (never 500)
    const badDatePrev = await req('POST', '/api/v1/contracts/preview-bills', {
      token: adminToken,
      body: {
        housingId,
        roomId,
        rentType: 'TENANT_RECEIVABLE',
        leaseStarttime: '2027-01-01',
        leaseEndtime: '2026-12-01',
        leasePrice: '3800.00',
        depositMoney: '3800.00',
        paymentMethod: 1,
      },
    });
    expect(badDatePrev.status).toBe(400);
    expect(badDatePrev.json.error?.code).toBe('VALIDATION_ERROR');

    // 3. Register tenant with helperMemberId: null & sign -> clears Room.helperMemberId while preserving Housing.helperMemberId
    const regTenant = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: {
        roomId,
        housingId,
        businessType: 'WHOLE',
        tenantNature: 'PERSONAL',
        name: '无协助租客',
        phone: '13988887777',
        salesmanMemberId: DEMO_IDS.memberAlphaAgent,
        helperMemberId: null,
        leaseStarttime: '2026-12-10',
        leaseEndtime: '2027-12-09',
        leasePrice: '3800.00',
        depositMoney: '3800.00',
        paymentMethod: 1,
      },
    });
    expect(regTenant.status).toBe(201);
    const tenantContractId = regTenant.json.data.id as string;
    createdContractIds.push(tenantContractId);

    const signTenant = await req('POST', `/api/v1/contracts/${tenantContractId}/sign`, {
      token: adminToken,
      body: { signMode: 'PAPER_UPLOAD', paperFileUrls: ['https://example.com/no-helper.pdf'] },
    });
    expect(signTenant.status).toBe(200);

    const roomAfterSign = await req('GET', `/api/v1/rooms/${roomId}/profile`, { token: adminToken });
    expect(roomAfterSign.status).toBe(200);
    expect(roomAfterSign.json.data.room.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAgent);
    expect(roomAfterSign.json.data.room.helperMemberId).toBeNull();

    const housingAfterSign = await req('GET', `/api/v1/housings/${housingId}`, { token: adminToken });
    expect(housingAfterSign.status).toBe(200);
    expect(housingAfterSign.json.data.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAdmin);
    expect(housingAfterSign.json.data.helperMemberId).toBe(DEMO_IDS.memberAlphaMgr);

    // 4. PUT /contracts/:id/tenant updates and then clears Room.helperMemberId without modifying Housing
    const setHelper = await req('PUT', `/api/v1/contracts/${tenantContractId}/tenant`, {
      token: adminToken,
      body: { helperMemberId: DEMO_IDS.memberAlphaAdmin },
    });
    expect(setHelper.status).toBe(200);
    const roomAfterSet = await req('GET', `/api/v1/rooms/${roomId}`, { token: adminToken });
    expect(roomAfterSet.status).toBe(200);
    expect(roomAfterSet.json.data.helperMemberId).toBe(DEMO_IDS.memberAlphaAdmin);

    const clearHelper = await req('PUT', `/api/v1/contracts/${tenantContractId}/tenant`, {
      token: adminToken,
      body: { helperMemberId: null },
    });
    expect(clearHelper.status).toBe(200);
    const roomAfterClear = await req('GET', `/api/v1/rooms/${roomId}`, { token: adminToken });
    expect(roomAfterClear.status).toBe(200);
    expect(roomAfterClear.json.data.helperMemberId).toBeNull();

    // 5. PUT /contracts/:id/tenant rejects leaseEndtime > hostingEndTime with 400 VALIDATION_ERROR; alignLandlord aligns to 2029-11-30
    const exceedUpd = await req('PUT', `/api/v1/contracts/${tenantContractId}/tenant`, {
      token: adminToken,
      body: { leaseEndtime: '2032-12-31' },
    });
    expect(exceedUpd.status).toBe(400);
    expect(exceedUpd.json.error?.code).toBe('VALIDATION_ERROR');

    const alignUpd = await req('PUT', `/api/v1/contracts/${tenantContractId}/tenant`, {
      token: adminToken,
      body: { leaseEndtime: '2032-12-31', alignLandlord: true },
    });
    expect(alignUpd.status).toBe(200);
    expect(alignUpd.json.data.contractEnd).toBe('2029-11-30');
  });

  it('M6 Phase 1 Fix: masks PAYABLE bill amounts on classic-bundle & rooms/:id/profile, masks LANDLORD_PAYABLE helperName, and shows the deleted housing status on retained landlord contracts', async () => {
    const stamp = Date.now().toString().slice(-6);
    const restrictSlice = {
      landlordFields: {
        landlordName: true,
        landlordPhone: true,
        purchasePrice: false,
        houseDeposit: true,
      },
      tenantFields: {
        tenantName: true,
        tenantPhone: true,
        leasePrice: true,
        tenantDeposit: true,
        assistantName: false,
      },
      creatorSelfBypass: false,
      salesmanSelfBypass: false,
      butlerSelfBypass: false,
    };

    const posRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `M6FIX-${stamp}`,
        roleName: `收房底价脱敏校验-${stamp}`,
        dataRange: 'STORE',
        viewHousingDataMode: 1,
        authCodes: [
          'lease:housing:view',
          'whole_look__housing_info',
          'whole_look_tenant_info',
          'contract:treaty:view',
        ],
        fieldMaskingConfig: {
          viewHouseJoePrice: false,
          viewTenantsHelperName: false,
          viewHouseName: true,
          viewHousePhone: true,
          viewHouseDepositMoney: true,
          viewTenantsName: true,
          viewTenantsPhone: true,
          viewLeasePrice: true,
          viewTenantsDepositMoney: true,
          viewPayInfo: true,
        },
        corePermissions: { WHOLE: restrictSlice, JOINT: restrictSlice, CENTRALIZED: restrictSlice },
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
    expect(posRes.status).toBe(201);
    const posId = posRes.json.data.id as string;
    createdPositionIds.push(posId);

    const userId = randomUUID();
    const memberId = randomUUID();
    createdUserIds.push(userId);
    createdMemberIds.push(memberId);
    const acc = `m6fix.${stamp}@demo.local`;

    await prisma.userAccount.create({
      data: {
        id: userId,
        username: acc,
        realName: 'M6脱敏测试员',
        phoneEncrypted: `enc-m6fix-${userId}`,
        phoneHash: `m6fix-hash-${userId}`,
        phoneMasked: '139****6666',
        passwordHash: hashPassword('DemoPass123!'),
        status: 'ACTIVE',
      },
    });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: memberId,
          companyId: DEMO_IDS.companyAlpha,
          userId,
          displayName: 'M6脱敏测试员',
          userNumber: `M6F-${stamp}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: DEMO_IDS.storePudong,
          positionId: posId,
          employmentStatus: 'ACTIVE',
        },
      });
    });

    const loginRes = await req('POST', '/api/v1/auth/login', {
      body: { account: acc, password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    expect(loginRes.status).toBe(200);
    const restrictedToken = loginRes.json.data.tokens.accessToken as string;

    // 1. Register WHOLE housing with landlord monthly price 7913.45 + helper
    const houseCode = `M6FIX-FY-${stamp}`;
    const hRes = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode,
        doorNumber: `M6F-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '9200.00',
        landlordNature: 'PERSONAL',
        landlordName: '王收房底价房东',
        landlordPhone: '13879130001',
        salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
        helperMemberId: DEMO_IDS.memberAlphaMgr,
        hostingStartTime: '2026-12-01',
        hostingEndTime: '2027-11-30',
        joePrice: '7913.45',
        depositMoney: '8000.00',
        paymentMethod: 1,
      },
    });
    expect(hRes.status).toBe(201);
    const housingId = hRes.json.data.id as string;
    const roomId = hRes.json.data.rooms[0].id as string;
    const lcId = hRes.json.data.landlordContractId as string;
    createdHousingIds.push(housingId);
    createdRoomIds.push(roomId);
    createdContractIds.push(lcId);

    // 2. Register tenant contract with RECEIVABLE 9200.00 + otherDeposits to verify RECEIVABLE bills are not falsely masked
    const tRes = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: {
        roomId,
        housingId,
        businessType: 'WHOLE',
        tenantNature: 'PERSONAL',
        name: '张正常租客',
        phone: '13992000001',
        salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
        leaseStarttime: '2026-12-05',
        leaseEndtime: '2027-11-30',
        leasePrice: '9200.00',
        depositMoney: '9200.00',
        paymentMethod: 1,
        otherDeposits: [{ costName: '门禁卡押金', costMethod: 1, costMoney: '150.00' }],
      },
    });
    expect(tRes.status).toBe(201);
    const tcId = tRes.json.data.id as string;
    createdContractIds.push(tcId);

    // 3. Restricted account checks: classic-bundle, rooms/:id/profile, landlord-detail, contracts?rentType=LANDLORD_PAYABLE, GET /contracts/:lcId
    const [rBundle, rProfile, rLandlordDetail, rContracts, rLcDetail] = await Promise.all([
      req('GET', `/api/v1/housings/${housingId}/classic-bundle`, { token: restrictedToken }),
      req('GET', `/api/v1/rooms/${roomId}/profile`, { token: restrictedToken }),
      req('GET', `/api/v1/housings/${housingId}/landlord-detail`, { token: restrictedToken }),
      req('GET', `/api/v1/contracts?rentType=LANDLORD_PAYABLE&keyword=${encodeURIComponent(houseCode)}`, {
        token: restrictedToken,
      }),
      req('GET', `/api/v1/contracts/${lcId}`, { token: restrictedToken }),
    ]);

    expect(rBundle.status).toBe(200);
    expect(rBundle.json.data.housing.ownerFloorPrice).toBeNull();
    expect(rBundle.json.data.landlordContracts[0].rentPrice).toBe('***');
    expect(rBundle.json.data.landlordBills.length).toBeGreaterThanOrEqual(1);
    for (const lb of rBundle.json.data.landlordBills) {
      expect(lb.receivableAmount).toBe('***');
      expect(lb.debtAmount).toBe('***');
    }
    expect(rBundle.json.data.tenantBills.length).toBeGreaterThanOrEqual(1);
    expect(rBundle.json.data.tenantBills.some((tb: { receivableAmount: string }) => tb.receivableAmount === '9200.00')).toBe(
      true,
    );
    const bundlePayableBillIds = new Set(rBundle.json.data.landlordBills.map((lb: { id: string }) => lb.id));
    const bundlePayableArrears = rBundle.json.data.arrearsBills.filter((ab: { id: string }) =>
      bundlePayableBillIds.has(ab.id),
    );
    expect(bundlePayableArrears.length).toBeGreaterThanOrEqual(1);
    for (const ab of bundlePayableArrears) {
      expect(ab.debtAmount).toBe('***');
    }
    expect(JSON.stringify(rBundle.json.data)).not.toContain('7913.45');

    expect(rProfile.status).toBe(200);
    expect(rProfile.json.data.landlordInfo.ownerFloorPrice).toBeNull();
    expect(rProfile.json.data.landlordInfo.landlordContract.rentPrice).toBe('***');
    const profPayableArrears = rProfile.json.data.arrearsBills.filter(
      (b: { tradeDirection: string }) => b.tradeDirection === 'PAYABLE',
    );
    expect(profPayableArrears.length).toBeGreaterThanOrEqual(1);
    for (const pb of profPayableArrears) {
      expect(pb.receivableAmount).toBe('***');
      expect(pb.realAmount).toBe('***');
      expect(pb.debtAmount).toBe('***');
    }
    const profRecvArrears = rProfile.json.data.arrearsBills.filter(
      (b: { tradeDirection: string }) => b.tradeDirection === 'RECEIVABLE',
    );
    expect(profRecvArrears.length).toBeGreaterThanOrEqual(1);
    expect(profRecvArrears.some((b: { receivableAmount: string }) => b.receivableAmount === '9200.00')).toBe(true);
    expect(JSON.stringify(rProfile.json.data)).not.toContain('7913.45');

    expect(rLandlordDetail.status).toBe(200);
    expect(rLandlordDetail.json.data.helperName).toContain('*');
    expect(rLandlordDetail.json.data.helperName).not.toBe('徐汇示例店长');
    expect(rLandlordDetail.json.data.landlordContract.rentPrice).toBeNull();
    for (const lb of rLandlordDetail.json.data.landlordContract.bills) {
      expect(lb.receivableAmount).toBe('***');
      expect(lb.realAmount).toBe('***');
      expect(lb.debtAmount).toBe('***');
    }

    expect(rContracts.status).toBe(200);
    expect(rContracts.json.data.length).toBe(1);
    expect(rContracts.json.data[0]._fieldPermissions.viewTenantsHelperName).toBe(false);
    expect(rContracts.json.data[0].helperName).toContain('*');
    expect(rContracts.json.data[0].helperName).not.toBe('徐汇示例店长');

    expect(rLcDetail.status).toBe(200);
    expect(rLcDetail.json.data.rentPrice).toBeNull();
    expect(rLcDetail.json.data.rentStages.length).toBeGreaterThanOrEqual(2);
    for (const st of rLcDetail.json.data.rentStages) {
      expect(st.stageAmount).toBe('***');
    }
    expect(JSON.stringify(rLcDetail.json.data)).not.toContain('7913.45');
    expect(JSON.stringify(rLcDetail.json.data)).not.toContain('15913.45');

    // 3b. Restricted tenant-lease-price account checks GET /api/v1/contracts/:tcId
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
        roleCode: `M6LEASE-${stamp}`,
        roleName: `出房租金脱敏校验-${stamp}`,
        dataRange: 'STORE',
        viewHousingDataMode: 1,
        authCodes: ['lease:housing:view', 'whole_look_tenant_info', 'contract:treaty:view'],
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
    const leaseAcc = `m6lease.${stamp}@demo.local`;

    await prisma.userAccount.create({
      data: {
        id: leaseUserId,
        username: leaseAcc,
        realName: 'M6出房脱敏测试员',
        phoneEncrypted: `enc-m6lease-${leaseUserId}`,
        phoneHash: `m6lease-hash-${leaseUserId}`,
        phoneMasked: '139****7777',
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
          displayName: 'M6出房脱敏测试员',
          userNumber: `M6L-${stamp}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: DEMO_IDS.storePudong,
          positionId: leasePosId,
          employmentStatus: 'ACTIVE',
        },
      });
    });

    const leaseLoginRes = await req('POST', '/api/v1/auth/login', {
      body: { account: leaseAcc, password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    expect(leaseLoginRes.status).toBe(200);
    const leaseRestrictedToken = leaseLoginRes.json.data.tokens.accessToken as string;

    const rTcDetail = await req('GET', `/api/v1/contracts/${tcId}`, { token: leaseRestrictedToken });
    expect(rTcDetail.status).toBe(200);
    expect(rTcDetail.json.data.rentPrice).toBeNull();
    expect(rTcDetail.json.data.depositMoney).toBeNull();
    expect(rTcDetail.json.data.rentStages.length).toBeGreaterThanOrEqual(2);
    for (const st of rTcDetail.json.data.rentStages) {
      expect(st.stageAmount).toBe('***');
    }
    expect(rTcDetail.json.data.otherDeposits).toEqual([
      expect.objectContaining({ costName: '门禁卡押金', costMoney: '***' }),
    ]);
    expect(JSON.stringify(rTcDetail.json.data)).not.toContain('9200.00');
    expect(JSON.stringify(rTcDetail.json.data)).not.toContain('150.00');

    // Create a settled RECEIVABLE OTHER_INCOME_EXPEND bill to also verify RECEIVABLE flows & otherPlans masking
    const feeSubject = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.feeSubject.findFirst({ where: { isActive: true }, select: { id: true } }),
    );
    expect(feeSubject?.id).toBeTruthy();
    const recvOtherRes = await req('POST', '/api/v1/finance/bills', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        housingId,
        roomId,
        tradeDirection: 'RECEIVABLE',
        sourceType: 'OTHER_INCOME_EXPEND',
        counterpartyType: 'TENANT',
        counterpartyName: '张正常租客',
        tradeDate: '2026-12-10',
        settleImmediately: true,
        paymentMethodCode: 'wechat_pay',
        items: [
          {
            feeSubjectId: feeSubject!.id,
            itemTradeDate: '2026-12-10',
            amount: '345.67',
            couponMoney: '0.00',
            earnestMoney: '0.00',
            discountMoney: '0.00',
            rentFreeMoney: '0.00',
            lateMoney: '0.00',
            costBearingParty: 'TENANT',
            remark: '租客杂费流水脱敏验证',
          },
        ],
      },
    });
    expect(recvOtherRes.status).toBe(201);

    // leaseRestrictedToken (viewLeasePrice=false, viewTenantsDepositMoney=false) must mask RECEIVABLE bills & flows on classic-bundle & rooms/:id/profile
    const [rLeaseBundle, rLeaseProfile] = await Promise.all([
      req('GET', `/api/v1/housings/${housingId}/classic-bundle`, { token: leaseRestrictedToken }),
      req('GET', `/api/v1/rooms/${roomId}/profile`, { token: leaseRestrictedToken }),
    ]);
    expect(rLeaseBundle.status).toBe(200);
    expect(rLeaseBundle.json.data.tenantBills.length).toBeGreaterThanOrEqual(1);
    for (const tb of rLeaseBundle.json.data.tenantBills) {
      expect(tb.receivableAmount).toBe('***');
      expect(tb.debtAmount).toBe('***');
    }
    expect(rLeaseBundle.json.data.otherPlans.length).toBeGreaterThanOrEqual(1);
    for (const op of rLeaseBundle.json.data.otherPlans) {
      expect(op.receivableAmount).toBe('***');
      expect(op.debtAmount).toBe('***');
    }
    const leaseBundleTenantBillIds = new Set(rLeaseBundle.json.data.tenantBills.map((tb: { id: string }) => tb.id));
    const leaseBundleRecvArrears = rLeaseBundle.json.data.arrearsBills.filter((ab: { id: string }) =>
      leaseBundleTenantBillIds.has(ab.id),
    );
    expect(leaseBundleRecvArrears.length).toBeGreaterThanOrEqual(1);
    for (const ab of leaseBundleRecvArrears) {
      expect(ab.debtAmount).toBe('***');
    }
    expect(rLeaseBundle.json.data.flows.length).toBeGreaterThanOrEqual(1);
    for (const fl of rLeaseBundle.json.data.flows) {
      expect(fl.tradeAmount).toBe('***');
    }
    expect(
      JSON.stringify({
        tenantBills: rLeaseBundle.json.data.tenantBills,
        otherPlans: rLeaseBundle.json.data.otherPlans,
        arrearsBills: leaseBundleRecvArrears,
        flows: rLeaseBundle.json.data.flows,
        tenantContracts: rLeaseBundle.json.data.tenantContracts,
        leaseOut: rLeaseBundle.json.data.performanceSummary.leaseOut,
      }),
    ).not.toContain('9200.00');
    expect(JSON.stringify(rLeaseBundle.json.data)).not.toContain('18550.00');
    expect(JSON.stringify(rLeaseBundle.json.data)).not.toContain('345.67');

    expect(rLeaseProfile.status).toBe(200);
    expect(rLeaseProfile.json.data.tenantBills.length).toBeGreaterThanOrEqual(1);
    for (const tb of rLeaseProfile.json.data.tenantBills) {
      expect(tb.receivableAmount).toBe('***');
      expect(tb.realAmount).toBe('***');
      expect(tb.debtAmount).toBe('***');
    }
    const leaseProfRecvArrears = rLeaseProfile.json.data.arrearsBills.filter(
      (b: { tradeDirection: string }) => b.tradeDirection === 'RECEIVABLE',
    );
    expect(leaseProfRecvArrears.length).toBeGreaterThanOrEqual(1);
    for (const ab of leaseProfRecvArrears) {
      expect(ab.receivableAmount).toBe('***');
      expect(ab.realAmount).toBe('***');
      expect(ab.debtAmount).toBe('***');
    }
    expect(rLeaseProfile.json.data.financeFlows.length).toBeGreaterThanOrEqual(1);
    for (const ff of rLeaseProfile.json.data.financeFlows) {
      expect(ff.tradeAmount).toBe('***');
    }
    expect(
      JSON.stringify({
        tenantBills: rLeaseProfile.json.data.tenantBills,
        otherPlans: rLeaseProfile.json.data.otherPlans,
        arrearsBills: leaseProfRecvArrears,
        depositBills: rLeaseProfile.json.data.depositBills,
        financeFlows: rLeaseProfile.json.data.financeFlows,
        contracts: rLeaseProfile.json.data.contracts,
      }),
    ).not.toContain('9200.00');
    expect(JSON.stringify(rLeaseProfile.json.data)).not.toContain('18550.00');
    expect(JSON.stringify(rLeaseProfile.json.data)).not.toContain('345.67');

    // 4. Privileged admin account still sees plaintext amounts & helperName
    const [aBundle, aProfile, aContracts, aLcDetail, aTcDetail] = await Promise.all([
      req('GET', `/api/v1/housings/${housingId}/classic-bundle`, { token: adminToken }),
      req('GET', `/api/v1/rooms/${roomId}/profile`, { token: adminToken }),
      req('GET', `/api/v1/contracts?rentType=LANDLORD_PAYABLE&keyword=${encodeURIComponent(houseCode)}`, {
        token: adminToken,
      }),
      req('GET', `/api/v1/contracts/${lcId}`, { token: adminToken }),
      req('GET', `/api/v1/contracts/${tcId}`, { token: adminToken }),
    ]);
    expect(aBundle.status).toBe(200);
    expect(aBundle.json.data.landlordBills.some((lb: { receivableAmount: string }) => lb.receivableAmount === '7913.45')).toBe(
      true,
    );
    expect(aBundle.json.data.tenantBills.some((tb: { receivableAmount: string }) => tb.receivableAmount === '9200.00')).toBe(
      true,
    );
    expect(aBundle.json.data.flows.some((fl: { tradeAmount: string }) => fl.tradeAmount === '345.67')).toBe(true);
    expect(aProfile.status).toBe(200);
    expect(
      aProfile.json.data.arrearsBills.some(
        (b: { tradeDirection: string; receivableAmount: string }) =>
          b.tradeDirection === 'PAYABLE' && b.receivableAmount === '7913.45',
      ),
    ).toBe(true);
    expect(
      aProfile.json.data.tenantBills.some((tb: { receivableAmount: string }) => tb.receivableAmount === '9200.00'),
    ).toBe(true);
    expect(aProfile.json.data.financeFlows.some((ff: { tradeAmount: string }) => ff.tradeAmount === '345.67')).toBe(true);
    expect(aContracts.status).toBe(200);
    expect(aContracts.json.data[0].helperName).toBe('徐汇示例店长');
    expect(aLcDetail.status).toBe(200);
    expect(aLcDetail.json.data.rentPrice).toBe('7913.45');
    expect(aLcDetail.json.data.rentStages[0].stageAmount).toBe('7913.45');
    expect(aLcDetail.json.data.rentStages[1].stageAmount).toBe('7913.45');
    expect(aTcDetail.status).toBe(200);
    expect(aTcDetail.json.data.rentPrice).toBe('9200.00');
    expect(aTcDetail.json.data.rentStages[0].stageAmount).toBe('9200.00');
    expect(aTcDetail.json.data.otherDeposits).toEqual([
      expect.objectContaining({ costName: '门禁卡押金', costMoney: '150.00' }),
    ]);

    // 5. 房源软删后，房东合同仍出现在列表和导出中，并显示「房源已删除」
    const softHouseCode = `M6SOFT-${stamp}`;
    const softH = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: softHouseCode,
        doorNumber: `M6S-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '3500.00',
        landlordNature: 'PERSONAL',
        landlordName: '软删状态测试房东',
        landlordPhone: '13800009911',
        hostingStartTime: '2026-12-01',
        hostingEndTime: '2027-11-30',
        joePrice: '2800.00',
        depositMoney: '2800.00',
        paymentMethod: 1,
      },
    });
    expect(softH.status).toBe(201);
    const softHousingId = softH.json.data.id as string;
    createdHousingIds.push(softHousingId);
    createdRoomIds.push(softH.json.data.rooms[0].id as string);
    const softContractId = softH.json.data.landlordContractId as string;
    createdContractIds.push(softContractId);

    const beforeSoftList = await req(
      'GET',
      `/api/v1/contracts?rentType=LANDLORD_PAYABLE&keyword=${encodeURIComponent(softHouseCode)}`,
      { token: adminToken },
    );
    expect(beforeSoftList.status).toBe(200);
    expect(beforeSoftList.json.data).toEqual([expect.objectContaining({ id: softContractId })]);

    const softDelRes = await req('POST', `/api/v1/housings/${softHousingId}/soft-delete`, { token: adminToken });
    expect(softDelRes.status).toBe(200);

    const afterSoftList = await req(
      'GET',
      `/api/v1/contracts?rentType=LANDLORD_PAYABLE&keyword=${encodeURIComponent(softHouseCode)}`,
      { token: adminToken },
    );
    expect(afterSoftList.status).toBe(200);
    expect(afterSoftList.json.data).toEqual([
      expect.objectContaining({
        id: softContractId,
        displayStatus: '房源已删除',
        tabStatus: beforeSoftList.json.data[0].tabStatus,
      }),
    ]);

    const afterSoftExport = await app.inject({
      method: 'GET',
      url: `/api/v1/contracts/export?rentType=LANDLORD_PAYABLE&keyword=${encodeURIComponent(softHouseCode)}`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(afterSoftExport.statusCode).toBe(200);
    const softWb = XLSX.read(afterSoftExport.rawPayload, { type: 'buffer' });
    const softRows = XLSX.utils.sheet_to_json<Array<string | number>>(softWb.Sheets[softWb.SheetNames[0]!]!, {
      header: 1,
    });
    expect(softRows).toHaveLength(2);
    const contractStatusColumn = softRows[0]!.indexOf('合同状态');
    expect(contractStatusColumn).toBeGreaterThanOrEqual(0);
    expect(softRows[1]![contractStatusColumn]).toBe('房源已删除');

    const restoreRes = await req('POST', `/api/v1/recycle-bin/housings/${softHousingId}/restore`, {
      token: adminToken,
    });
    expect(restoreRes.status).toBe(200);

    const afterRestoreList = await req(
      'GET',
      `/api/v1/contracts?rentType=LANDLORD_PAYABLE&keyword=${encodeURIComponent(softHouseCode)}`,
      { token: adminToken },
    );
    expect(afterRestoreList.status).toBe(200);
    expect(afterRestoreList.json.data).toEqual([expect.objectContaining({ id: softContractId })]);
    expect(afterRestoreList.json.data[0].displayStatus).not.toBe('房源已删除');
  });

  it('M6 Phase 1 Fix (ENTERPRISE): masks enterpriseInfo, contractExtrasJson.enterpriseInfo, refundBank, cohabitants & landlord-detail enterpriseName', async () => {
    const stamp = Date.now().toString().slice(-6);
    const entNoPermSlice = {
      landlordFields: {
        landlordName: false,
        landlordPhone: true,
        purchasePrice: true,
        houseDeposit: true,
        landlordIdCard: false,
        bankName: false,
        bankCardNo: false,
        payeeName: false,
      },
      tenantFields: {
        tenantName: false,
        tenantPhone: true,
        leasePrice: true,
        tenantDeposit: true,
        assistantName: true,
        idNumber: false,
        cohabitants: false,
      },
      creatorSelfBypass: false,
      salesmanSelfBypass: false,
      butlerSelfBypass: false,
    };

    const entPosRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `M6ENT-${stamp}`,
        roleName: `企业信息脱敏校验-${stamp}`,
        dataRange: 'STORE',
        viewHousingDataMode: 1,
        authCodes: [
          'lease:housing:view',
          'whole_look__housing_info',
          'whole_look_tenant_info',
          'contract:treaty:view',
        ],
        fieldMaskingConfig: {
          viewHouseJoePrice: true,
          viewHouseDepositMoney: true,
          viewHouseName: false,
          viewHousePhone: true,
          viewTenantsName: false,
          viewTenantsPhone: true,
          viewLeasePrice: true,
          viewTenantsDepositMoney: true,
          viewTenantsHelperName: true,
          viewIdCard: false,
          viewTransferAccounts: false,
          viewAccountNumber: false,
          viewTransferBank: false,
          viewCohabit: false,
          viewPayInfo: true,
        },
        corePermissions: {
          WHOLE: entNoPermSlice,
          JOINT: entNoPermSlice,
          CENTRALIZED: entNoPermSlice,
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
    expect(entPosRes.status).toBe(201);
    const entPosId = entPosRes.json.data.id as string;
    createdPositionIds.push(entPosId);

    const entUserId = randomUUID();
    const entMemberId = randomUUID();
    createdUserIds.push(entUserId);
    createdMemberIds.push(entMemberId);
    const entAcc = `m6ent.${stamp}@demo.local`;

    await prisma.userAccount.create({
      data: {
        id: entUserId,
        username: entAcc,
        realName: 'M6企业脱敏测试员',
        phoneEncrypted: `enc-m6ent-${entUserId}`,
        phoneHash: `m6ent-hash-${entUserId}`,
        phoneMasked: '139****8888',
        passwordHash: hashPassword('DemoPass123!'),
        status: 'ACTIVE',
      },
    });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: entMemberId,
          companyId: DEMO_IDS.companyAlpha,
          userId: entUserId,
          displayName: 'M6企业脱敏测试员',
          userNumber: `M6E-${stamp}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: DEMO_IDS.storePudong,
          positionId: entPosId,
          employmentStatus: 'ACTIVE',
        },
      });
    });

    const entLoginRes = await req('POST', '/api/v1/auth/login', {
      body: { account: entAcc, password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    expect(entLoginRes.status).toBe(200);
    const entRestrictedToken = entLoginRes.json.data.tokens.accessToken as string;

    // Partial bank permission role R2 (only viewTransferBank: true; viewTransferAccounts & viewAccountNumber: false; bankCardNo: false)
    const partialBankSlice = {
      ...entNoPermSlice,
      landlordFields: {
        ...entNoPermSlice.landlordFields,
        bankName: true,
      },
    };
    const bankPosRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `M6BANK-${stamp}`,
        roleName: `银行字段分权校验-${stamp}`,
        dataRange: 'STORE',
        viewHousingDataMode: 1,
        authCodes: ['lease:housing:view', 'whole_look__housing_info', 'contract:treaty:view'],
        fieldMaskingConfig: {
          viewHouseName: false,
          viewTenantsName: false,
          viewTransferAccounts: false,
          viewAccountNumber: false,
          viewTransferBank: true,
        },
        corePermissions: {
          WHOLE: partialBankSlice,
          JOINT: partialBankSlice,
          CENTRALIZED: partialBankSlice,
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
    expect(bankPosRes.status).toBe(201);
    const bankPosId = bankPosRes.json.data.id as string;
    createdPositionIds.push(bankPosId);

    const bankUserId = randomUUID();
    const bankMemberId = randomUUID();
    createdUserIds.push(bankUserId);
    createdMemberIds.push(bankMemberId);
    const bankAcc = `m6bank.${stamp}@demo.local`;

    await prisma.userAccount.create({
      data: {
        id: bankUserId,
        username: bankAcc,
        realName: 'M6银行分权测试员',
        phoneEncrypted: `enc-m6bank-${bankUserId}`,
        phoneHash: `m6bank-hash-${bankUserId}`,
        phoneMasked: '139****8889',
        passwordHash: hashPassword('DemoPass123!'),
        status: 'ACTIVE',
      },
    });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: bankMemberId,
          companyId: DEMO_IDS.companyAlpha,
          userId: bankUserId,
          displayName: 'M6银行分权测试员',
          userNumber: `M6B-${stamp}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: DEMO_IDS.storePudong,
          positionId: bankPosId,
          employmentStatus: 'ACTIVE',
        },
      });
    });

    const bankLoginRes = await req('POST', '/api/v1/auth/login', {
      body: { account: bankAcc, password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    expect(bankLoginRes.status).toBe(200);
    const bankPartialToken = bankLoginRes.json.data.tokens.accessToken as string;

    // Partial bank permission role R3 (viewTransferBank=true, bankName=true, bankCardNo=true, but viewTransferAccounts=false, viewAccountNumber=false, payeeName=false)
    const r3BankSlice = {
      ...entNoPermSlice,
      landlordFields: {
        ...entNoPermSlice.landlordFields,
        bankName: true,
        bankCardNo: true,
        payeeName: false,
      },
    };
    const r3PosRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `M6BNK3-${stamp}`,
        roleName: `银行字段分权R3校验-${stamp}`,
        dataRange: 'STORE',
        viewHousingDataMode: 1,
        authCodes: ['lease:housing:view', 'whole_look__housing_info', 'contract:treaty:view'],
        fieldMaskingConfig: {
          viewHouseName: false,
          viewTenantsName: false,
          viewTransferAccounts: false,
          viewAccountNumber: false,
          viewTransferBank: true,
        },
        corePermissions: {
          WHOLE: r3BankSlice,
          JOINT: r3BankSlice,
          CENTRALIZED: r3BankSlice,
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
    expect(r3PosRes.status).toBe(201);
    const r3PosId = r3PosRes.json.data.id as string;
    createdPositionIds.push(r3PosId);

    const r3UserId = randomUUID();
    const r3MemberId = randomUUID();
    createdUserIds.push(r3UserId);
    createdMemberIds.push(r3MemberId);
    const r3Acc = `m6bnk3.${stamp}@demo.local`;

    await prisma.userAccount.create({
      data: {
        id: r3UserId,
        username: r3Acc,
        realName: 'M6银行分权R3测试员',
        phoneEncrypted: `enc-m6bnk3-${r3UserId}`,
        phoneHash: `m6bnk3-hash-${r3UserId}`,
        phoneMasked: '139****8890',
        passwordHash: hashPassword('DemoPass123!'),
        status: 'ACTIVE',
      },
    });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: r3MemberId,
          companyId: DEMO_IDS.companyAlpha,
          userId: r3UserId,
          displayName: 'M6银行分权R3测试员',
          userNumber: `M6B3-${stamp}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: DEMO_IDS.storePudong,
          positionId: r3PosId,
          employmentStatus: 'ACTIVE',
        },
      });
    });

    const r3LoginRes = await req('POST', '/api/v1/auth/login', {
      body: { account: r3Acc, password: 'DemoPass123!', companyId: DEMO_IDS.companyAlpha },
    });
    expect(r3LoginRes.status).toBe(200);
    const r3BankToken = r3LoginRes.json.data.tokens.accessToken as string;

    // 1. Register ENTERPRISE landlord housing
    const landlordCompany = `上海机密房东企业_${stamp}有限公司`;
    const landlordLegal = '王机密法人';
    const landlordOperator = '李机密经办';
    const landlordPayeeName = '房东收款账户名';
    const landlordBankName = '中国农业银行陆家嘴支行';
    const entHRes = await req('POST', '/api/v1/housings/register', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: `M6ENT-FY-${stamp}`,
        doorNumber: `M6E-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '7500.00',
        landlordNature: 'ENTERPRISE',
        landlordPhone: '13866660001',
        salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
        hostingStartTime: '2026-12-01',
        hostingEndTime: '2027-11-30',
        joePrice: '6000.00',
        depositMoney: '6000.00',
        paymentMethod: 1,
        enterpriseInfo: {
          companyName: landlordCompany,
          businessLicenseNo: '91310115MA1K88888A',
          legalPersonName: landlordLegal,
          legalPersonIdType: 'ID_CARD',
          operatorName: landlordOperator,
          operatorIdType: 'ID_CARD',
        },
        payeeAccount: {
          transferAccounts: landlordPayeeName,
          accountNumber: '6228480012345678901',
          transferBank: landlordBankName,
        },
      },
    });
    expect(entHRes.status).toBe(201);
    const entHousingId = entHRes.json.data.id as string;
    const entRoomId = entHRes.json.data.rooms[0].id as string;
    const entLcId = entHRes.json.data.landlordContractId as string;
    createdHousingIds.push(entHousingId);
    createdRoomIds.push(entRoomId);
    createdContractIds.push(entLcId);

    // 2. Register ENTERPRISE tenant contract
    const tenantCompany = `上海机密租客企业_${stamp}有限公司`;
    const tenantLegal = '张机密法人';
    const tenantOperator = '赵机密经办';
    const tenantPayeeName = '租客退费账户名';
    const tenantBankName = '中国招商银行张江支行';
    const cohabitName = '陈机密同住人';
    const entTRes = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: {
        roomId: entRoomId,
        housingId: entHousingId,
        businessType: 'WHOLE',
        tenantNature: 'ENTERPRISE',
        name: tenantCompany,
        phone: '13966660002',
        salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
        leaseStarttime: '2026-12-05',
        leaseEndtime: '2027-11-30',
        leasePrice: '7500.00',
        depositMoney: '7500.00',
        paymentMethod: 1,
        enterpriseInfo: {
          companyName: tenantCompany,
          businessLicenseNo: '91310115MA1K99999B',
          legalPersonName: tenantLegal,
          legalPersonIdType: 'ID_CARD',
          operatorName: tenantOperator,
          operatorIdType: 'ID_CARD',
        },
        refundBank: {
          transferAccounts: tenantPayeeName,
          accountNumber: '6214830098765432109',
          transferBank: tenantBankName,
        },
        cohabitants: [
          {
            name: cohabitName,
            phone: '13711112222',
            idType: 'ID_CARD',
            idNumber: '310115199501011234',
            checkTime: '2026-12-05',
            moveTime: '2027-11-30',
          },
        ],
      },
    });
    expect(entTRes.status).toBe(201);
    const entTcId = entTRes.json.data.id as string;
    createdContractIds.push(entTcId);

    // 3. Restricted account checks: GET /contracts/:tcId, GET /contracts/:lcId, GET /housings/:id/landlord-detail
    const [rEntTc, rEntLc, rEntLd] = await Promise.all([
      req('GET', `/api/v1/contracts/${entTcId}`, { token: entRestrictedToken }),
      req('GET', `/api/v1/contracts/${entLcId}`, { token: entRestrictedToken }),
      req('GET', `/api/v1/housings/${entHousingId}/landlord-detail`, { token: entRestrictedToken }),
    ]);

    expect(rEntTc.status).toBe(200);
    expect(rEntTc.json.data.counterpartyNameSnapshot).toContain('*');
    expect(rEntTc.json.data.counterpartyNameSnapshot).not.toBe(tenantCompany);
    expect(rEntTc.json.data.enterpriseInfo.companyName).toBe(rEntTc.json.data.counterpartyNameSnapshot);
    expect(rEntTc.json.data.enterpriseInfo.legalPersonName).toContain('*');
    expect(rEntTc.json.data.enterpriseInfo.legalPersonName).not.toBe(tenantLegal);
    expect(rEntTc.json.data.enterpriseInfo.operatorName).toContain('*');
    expect(rEntTc.json.data.enterpriseInfo.operatorName).not.toBe(tenantOperator);
    expect(rEntTc.json.data.contractExtrasJson.enterpriseInfo.companyName).toBe(
      rEntTc.json.data.counterpartyNameSnapshot,
    );
    expect(rEntTc.json.data.contractExtrasJson.enterpriseInfo.businessLicenseNoMasked).toBeNull();
    expect(rEntTc.json.data.refundBank).toBeNull();
    expect(rEntTc.json.data.cohabitants).toEqual([]);
    expect(rEntTc.json.data.contractExtrasJson.cohabitants).toEqual([]);
    const rEntTcRaw = JSON.stringify(rEntTc.json.data);
    expect(rEntTcRaw).not.toContain(tenantCompany);
    expect(rEntTcRaw).not.toContain(tenantLegal);
    expect(rEntTcRaw).not.toContain(tenantOperator);
    expect(rEntTcRaw).not.toContain(tenantPayeeName);
    expect(rEntTcRaw).not.toContain(tenantBankName);
    expect(rEntTcRaw).not.toContain('2109');
    expect(rEntTcRaw).not.toContain(cohabitName);

    expect(rEntLc.status).toBe(200);
    expect(rEntLc.json.data.counterpartyNameSnapshot).toContain('*');
    expect(rEntLc.json.data.counterpartyNameSnapshot).not.toBe(landlordCompany);
    expect(rEntLc.json.data.enterpriseInfo.companyName).toBe(rEntLc.json.data.counterpartyNameSnapshot);
    expect(rEntLc.json.data.enterpriseInfo.legalPersonName).toContain('*');
    expect(rEntLc.json.data.enterpriseInfo.legalPersonName).not.toBe(landlordLegal);
    expect(rEntLc.json.data.enterpriseInfo.operatorName).toContain('*');
    expect(rEntLc.json.data.enterpriseInfo.operatorName).not.toBe(landlordOperator);
    expect(rEntLc.json.data.refundBank).toBeNull();
    const rEntLcRaw = JSON.stringify(rEntLc.json.data);
    expect(rEntLcRaw).not.toContain(landlordCompany);
    expect(rEntLcRaw).not.toContain(landlordLegal);
    expect(rEntLcRaw).not.toContain(landlordOperator);
    expect(rEntLcRaw).not.toContain(landlordPayeeName);
    expect(rEntLcRaw).not.toContain(landlordBankName);

    expect(rEntLd.status).toBe(200);
    expect(rEntLd.json.data.enterpriseName).toContain('*');
    expect(rEntLd.json.data.enterpriseName).not.toBe(landlordCompany);
    expect(rEntLd.json.data.payeeAccount).toBeNull();
    expect(JSON.stringify(rEntLd.json.data)).not.toContain(landlordCompany);

    // 4. Partial bank permission check: only viewTransferBank=true masks account name and hides card number across contracts & landlord-detail (both R2 & R3)
      const [rPartialTc, rPartialLd, r3Ld] = await Promise.all([
      req('GET', `/api/v1/contracts/${entTcId}`, { token: bankPartialToken }),
      req('GET', `/api/v1/housings/${entHousingId}/landlord-detail`, { token: bankPartialToken }),
      req('GET', `/api/v1/housings/${entHousingId}/landlord-detail`, { token: r3BankToken }),
    ]);
    expect(rPartialTc.status).toBe(200);
    expect(rPartialTc.json.data.refundBank).toEqual({
      transferAccounts: expect.stringContaining('*'),
      accountNumberMasked: null,
      transferBank: tenantBankName,
    });
    expect(rPartialTc.json.data.refundBank.transferAccounts).not.toBe(tenantPayeeName);

    expect(rPartialLd.status).toBe(200);
    expect(rPartialLd.json.data.payeeAccount).toEqual({
      transferAccounts: expect.stringContaining('*'),
      accountNumberMasked: null,
      transferBank: landlordBankName,
    });
    expect(rPartialLd.json.data.payeeAccount.transferAccounts).not.toBe(landlordPayeeName);
    expect(rPartialLd.json.data.payeeAccount?.accountNumberMasked).toBeNull();
    expect(rPartialLd.json.data.payeeAccount?.transferAccounts ?? '').not.toContain('8901');

    expect(r3Ld.status).toBe(200);
    expect(r3Ld.json.data.payeeAccount).toEqual({
      transferAccounts: expect.stringContaining('*'),
      accountNumberMasked: null,
      transferBank: landlordBankName,
    });
    expect(r3Ld.json.data.payeeAccount.transferAccounts).not.toBe(landlordPayeeName);
    expect(r3Ld.json.data.payeeAccount?.accountNumberMasked).toBeNull();
    expect(r3Ld.json.data.payeeAccount?.transferAccounts ?? '').not.toContain('8901');
    expect(r3Ld.json.data.payeeAccount?.accountNumberMasked ?? '').not.toMatch(/8901/);
    const r3LdText = JSON.stringify(r3Ld.json.data);
    expect(r3LdText).not.toContain(landlordPayeeName);

    // 5. Privileged admin account still sees full plaintext enterprise, bank & cohabitant data
    const [aEntTc, aEntLc, aEntLd] = await Promise.all([
      req('GET', `/api/v1/contracts/${entTcId}`, { token: adminToken }),
      req('GET', `/api/v1/contracts/${entLcId}`, { token: adminToken }),
      req('GET', `/api/v1/housings/${entHousingId}/landlord-detail`, { token: adminToken }),
    ]);

    expect(aEntTc.status).toBe(200);
    expect(aEntTc.json.data.counterpartyNameSnapshot).toBe(tenantCompany);
    expect(aEntTc.json.data.enterpriseInfo).toEqual({
      companyName: tenantCompany,
      legalPersonName: tenantLegal,
      operatorName: tenantOperator,
    });
    expect(aEntTc.json.data.contractExtrasJson.enterpriseInfo.companyName).toBe(tenantCompany);
    expect(aEntTc.json.data.refundBank).toEqual({
      transferAccounts: tenantPayeeName,
      accountNumberMasked: '**** **** **** 2109',
      transferBank: tenantBankName,
    });
    expect(aEntTc.json.data.cohabitants).toHaveLength(1);
    expect(aEntTc.json.data.cohabitants[0].name).toBe(cohabitName);

    expect(aEntLc.status).toBe(200);
    expect(aEntLc.json.data.enterpriseInfo).toEqual({
      companyName: landlordCompany,
      legalPersonName: landlordLegal,
      operatorName: landlordOperator,
    });
    expect(aEntLc.json.data.refundBank).toEqual({
      transferAccounts: landlordPayeeName,
      accountNumberMasked: '**** **** **** 8901',
      transferBank: landlordBankName,
    });

    expect(aEntLd.status).toBe(200);
    expect(aEntLd.json.data.enterpriseName).toBe(landlordCompany);
    expect(aEntLd.json.data.payeeAccount).toEqual({
      transferAccounts: landlordPayeeName,
      accountNumberMasked: '**** **** **** 8901',
      transferBank: landlordBankName,
    });
  });
});

describe('储备房源批量改派的历史分组授权与等锁撤权', () => {
  type Tx = import('@mengine/database').TenantTxClient;
  type JsonObject = import('@mengine/database').Prisma.JsonObject;
  const companyId = DEMO_IDS.companyAlpha;
  const actor = randomUUID();
  const userId = randomUUID();
  const positionId = randomUUID();
  const groupId = DEMO_IDS.groupPudongB;
  const url = '/api/v1/crm/reserve-housings/batch-salesman';
  const receiptUrl = url + '/receipt?includeResult=true';
  const actionCode = 'CRM_RESERVE_HOUSING_BATCH_SALESMAN';
  const ids: string[] = [];
  let app: NestFastifyApplication;
  let db: TenantPrismaService;
  let token: string;

  const corePrice = (allowed: boolean) => ({ WHOLE: { landlordFields: { purchasePrice: allowed } } });
  const transfer = (endpoint: string, body: object, method: 'POST' | 'PATCH' = 'POST') => app.inject({
    method, url: endpoint, headers: { authorization: 'Bearer ' + token }, payload: body,
  }).then((response) => ({ status: response.statusCode, body: response.json(), raw: response.body }));

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    db = app.get(TenantPrismaService);
    const password = randomUUID();
    const username = 'rh.' + userId + '@demo.local';
    await db.withTenant(companyId, async (tx) => {
      const grants = await tx.platformPermissionCatalog.findMany({
        where: { authCode: { in: ['lease:housing:view', 'lease:housing:write', 'reserve_housing_batch_saleman'] } },
        select: { id: true, authCode: true },
      });
      expect(grants).toHaveLength(3);
      await tx.positionRole.create({ data: {
        id: positionId, companyId, roleCode: 'RH-' + positionId, roleName: '测试-勿用 等锁撤权', dataRange: 'GROUP',
        fieldMaskingConfig: { viewHouseJoePrice: true }, corePermissions: corePrice(true),
        visibleRangePolicy: { create: { companyId, canSeeStoreGroupIds: [groupId] } },
        permissions: { create: grants.map((g) => ({ companyId, permissionId: g.id, authCode: g.authCode })) },
      } });
      await tx.userAccount.create({ data: {
        id: userId, username, realName: '测试-勿用 改派', phoneEncrypted: 'enc-' + userId, phoneHash: 'hash-' + userId,
        phoneMasked: '138****0000', passwordHash: hashPassword(password),
      } });
      await tx.companyMember.create({ data: {
        id: actor, companyId, userId, positionId, storeId: DEMO_IDS.storePudong, groupId: DEMO_IDS.groupPudongA,
        departmentId: DEMO_IDS.deptAlphaPudong, userNumber: actor, displayName: '测试-勿用 改派',
      } });
    });
    const loggedIn = await app.inject({
      method: 'POST', url: '/api/v1/auth/login', payload: { account: username, password, companyId },
    });
    expect(loggedIn.statusCode).toBe(200);
    token = loggedIn.json().data.tokens.accessToken;
  });

  afterAll(async () => {
    try {
      if (db) await db.withTenant(companyId, async (tx) => {
        await tx.domainOutboxEvent.deleteMany({ where: { aggregateId: actor, eventType: 'crm.batch_salesman_transferred' } });
        await tx.reserveHousing.deleteMany({ where: { id: { in: ids } } });
        await tx.companyMember.deleteMany({ where: { id: actor } });
        await tx.userAccount.deleteMany({ where: { id: userId } });
        await tx.positionRole.deleteMany({ where: { id: positionId } });
      });
    } finally {
      await app?.close();
    }
  });

  async function privateHousing() {
    const row = await db.withTenant(companyId, (tx) => tx.reserveHousing.create({ data: {
      companyId, storeId: DEMO_IDS.storePudong, groupId, businessType: 'WHOLE', plateType: 'PRIVATE',
      propertyAddress: '测试-勿用 改派 ' + randomUUID(), expectedPrice: '1800',
      creatorMemberId: DEMO_IDS.memberAlphaAdmin, salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
      followerMemberId: DEMO_IDS.memberAlphaAdmin,
    } }));
    ids.push(row.id);
    return row.id;
  }

  function assertDenied(result: Awaited<ReturnType<typeof transfer>>, id: string) {
    expect(result.status, result.raw).toBe(403);
    expect(result.raw).not.toContain(id);
    expect(result.raw).not.toContain('updatedIds');
  }

  it('11391e6 的 GROUP 回执缺少原授权组集合，两个入口在撤权前后均拒绝归属无证的私盘', async () => {
    const id = await privateHousing();
    const body = {
      targetType: 'RESERVE_HOUSING', operationId: randomUUID(), ids: [id], newSalesmanMemberId: actor,
      filters: { plateType: 'PRIVATE' },
    };
    const first = await transfer(url, body);
    expect(first.status).toBe(200);
    expect(first.body.data.updatedIds).toEqual([id]);
    const legacy = { ...body, operationId: randomUUID() };
    await db.withTenant(companyId, async (tx) => {
      const receipt = await tx.financialAuditLog.findFirstOrThrow({ where: { afterState: { path: ['operationId'], equals: body.operationId } } });
      const saved = receipt.afterState as JsonObject;
      const scope = saved.workScope as JsonObject;
      expect(scope.allowedGroupIds).toEqual([DEMO_IDS.groupPudongA, groupId]);
      // 保留 11391e6 实际存储的七个范围字段，并让行和回执拥有同一事务版本。
      const { mode, cityId, storeId, dataRange, groupId: employeeGroup, isSuperManager, allowedStoreIds } = scope;
      const workScope = { mode, cityId, storeId, dataRange, groupId: employeeGroup, isSuperManager, allowedStoreIds };
      const afterState: JsonObject = { ...saved, operationId: legacy.operationId, workScope };
      delete afterState.filterScopeRecords;
      delete afterState.scopeRecords;
      await tx.financialAuditLog.create({ data: {
        companyId, actionCode, entityType: 'ReserveHousing', entityId: actor, actorMemberId: actor, afterState,
      } });
      await tx.reserveHousing.update({ where: { id }, data: { salesmanMemberId: actor, followerMemberId: actor } });
    });
    for (const endpoint of [receiptUrl, url]) assertDenied(await transfer(endpoint, legacy), id);
    try {
      await db.withTenant(companyId, (tx) => tx.visibleRangePolicy.update({
        where: { positionId }, data: { canSeeStoreGroupIds: [] },
      }));
      for (const endpoint of [receiptUrl, url]) assertDenied(await transfer(endpoint, legacy), id);
    } finally {
      await db.withTenant(companyId, (tx) => tx.visibleRangePolicy.update({
        where: { positionId }, data: { canSeeStoreGroupIds: [groupId] },
      }));
    }
  });

  it('回执计数与命中 ID 不符时，两个入口在取得房源行锁之前即拒绝', async () => {
    const id = await privateHousing();
    const body = { targetType: 'RESERVE_HOUSING', ids: [id], operationId: randomUUID(), newSalesmanMemberId: actor };
    const first = await transfer(url, body);
    expect(first.status).toBe(200);
    expect(first.body.data.updatedIds).toEqual([id]);
    const invalid = { ...body, operationId: randomUUID() };
    await db.withTenant(companyId, async (tx) => {
      const receipt = await tx.financialAuditLog.findFirstOrThrow({
        where: { actorMemberId: actor, afterState: { path: ['operationId'], equals: body.operationId } },
      });
      await tx.financialAuditLog.create({ data: {
        companyId, actionCode, entityType: receipt.entityType, entityId: actor, actorMemberId: actor,
        afterState: { ...(receipt.afterState as JsonObject), operationId: invalid.operationId, updatedCount: 0 },
      } });
    });
    await db.withTenant(companyId, async (holder) => {
      await holder.$queryRaw`SELECT id FROM reserve_housings WHERE id = ${id}::uuid FOR UPDATE`;
      for (const endpoint of [receiptUrl, url]) assertDenied(await transfer(endpoint, invalid), id);
    });
  });

  async function waitForBlockedRequest(pid: number) {
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      const [entry] = await db.runtime.$queryRaw<Array<{ waiting: boolean }>>`
        SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))) AS waiting
      `;
      if (entry.waiting) return;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    throw new Error('请求没有进入指定锁的等待队列');
  }

  it.each([
    { entry: '首次改派', lock: '操作锁' }, { entry: '首次改派', lock: '房源行锁' },
    { entry: '核验回执', lock: '操作锁' }, { entry: '核验回执', lock: '房源行锁' },
    { entry: '重放改派', lock: '操作锁' }, { entry: '重放改派', lock: '房源行锁' },
  ])('$entry 等待$lock期间撤销报价授权，返回 403 且不写入', async ({ entry, lock }) => {
    const id = await privateHousing();
    const body = { targetType: 'RESERVE_HOUSING', operationId: randomUUID(), ids: [id],
      newSalesmanMemberId: actor, filters: { priceMax: '2000' } };
    const replay = entry !== '首次改派';
    const endpoint = entry === '核验回执' ? receiptUrl : url;
    const auditWhere = { actorMemberId: actor, actionCode, afterState: { path: ['operationId'], equals: body.operationId } };
    const outboxWhere = { aggregateId: actor, eventType: 'crm.batch_salesman_transferred' };
    const snapshot = (tx: Tx) => Promise.all([
      tx.reserveHousing.findUniqueOrThrow({ where: { id }, select: { salesmanMemberId: true, followerMemberId: true, updatedAt: true } }),
      tx.domainOutboxEvent.count({ where: outboxWhere }),
    ]);
    if (replay) {
      const first = await transfer(url, body);
      expect(first.status).toBe(200);
      expect(first.body.data.updatedIds).toEqual([id]);
      // 模拟回执在操作锁持有者提交时才首次对等待的请求可见。
      if (lock === '操作锁') body.operationId = randomUUID();
    }
    const before = await db.withTenant(companyId, snapshot);
    let pending: ReturnType<typeof transfer> | undefined;
    try {
      await db.withTenant(companyId, async (holder) => {
        if (lock === '操作锁') {
          const key = [companyId, actor, actionCode, body.operationId].join('/');
          await holder.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
          if (replay) {
            const source = await holder.financialAuditLog.findFirstOrThrow({
              where: { actorMemberId: actor, actionCode, afterState: { path: ['ids'], equals: [id] } },
            });
            await holder.financialAuditLog.create({ data: {
              companyId, actionCode, entityType: source.entityType, entityId: source.entityId, actorMemberId: actor,
              afterState: { ...(source.afterState as JsonObject), operationId: body.operationId },
            } });
          }
        } else {
          await holder.$queryRaw`SELECT id FROM reserve_housings WHERE id = ${id}::uuid FOR UPDATE`;
        }
        const [{ pid }] = await holder.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        pending = transfer(endpoint, body);
        await waitForBlockedRequest(pid);
        await db.withTenant(companyId, (tx) => tx.positionRole.update({ where: { id: positionId },
          data: lock === '操作锁' ? { fieldMaskingConfig: { viewHouseJoePrice: false } } : { corePermissions: corePrice(false) },
        }));
      });
      assertDenied(await pending!, id);
      expect(await db.withTenant(companyId, snapshot)).toEqual(before);
      expect(await db.withTenant(companyId, (tx) => tx.financialAuditLog.count({ where: auditWhere }))).toBe(replay ? 1 : 0);
    } finally {
      await pending;
      await db.withTenant(companyId, (tx) => tx.positionRole.update({ where: { id: positionId },
        data: { fieldMaskingConfig: { viewHouseJoePrice: true }, corePermissions: corePrice(true) },
      }));
    }
  });

  it.each(['编辑报价', '转正自带底价'] as const)('%s 等待物业行锁期间撤权时返回 403', async (operation) => {
    const id = await privateHousing();
    await db.withTenant(companyId, (tx) => tx.reserveHousing.update({ where: { id }, data: { auditStatus: 'APPROVED' } }));
    const communityId = DEMO_IDS.communityAlpha1;
    const rowUrl = '/api/v1/crm/reserve-housings/' + id;
    let pending: ReturnType<typeof transfer> | undefined;
    try {
      await db.withTenant(companyId, async (holder) => {
        await holder.$queryRaw`SELECT id FROM property_communities WHERE id = ${communityId}::uuid FOR UPDATE`;
        const [{ pid }] = await holder.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        pending = operation === '编辑报价'
          ? transfer(rowUrl, { expectedPrice: '2000', propertyCommunityId: communityId }, 'PATCH')
          : transfer(rowUrl + '/convert', {
              communityId, doorNumber: '测试-勿用 ' + id, roomNumber: '整套', pricingAmount: '2000', ownerFloorPrice: '2000',
            });
        await waitForBlockedRequest(pid);
        await db.withTenant(companyId, (tx) => tx.positionRole.update({
          where: { id: positionId }, data: { fieldMaskingConfig: { viewHouseJoePrice: false } },
        }));
      });
      assertDenied(await pending!, id);
      const row = await db.withTenant(companyId, (tx) => tx.reserveHousing.findUniqueOrThrow({ where: { id } }));
      expect(row.deletedAt).toBeNull();
      expect(row.expectedPrice?.toString()).toBe('1800');
    } finally {
      await pending;
      await db.withTenant(companyId, (tx) => tx.positionRole.update({
        where: { id: positionId }, data: { fieldMaskingConfig: { viewHouseJoePrice: true } },
      }));
    }
  });
});

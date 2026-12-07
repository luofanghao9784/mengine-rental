import path from 'node:path';
import dotenv from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createRuntimePrismaClient,
  listUserCompaniesViaRlsHelper,
  runInTenantTx,
} from '../src/client';
import { DEMO_IDS } from '../scripts/seed-demo';
import { EXT_IDS } from '../scripts/seed-qft-extensions';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

describe('PostgreSQL 16+ FORCE ROW LEVEL SECURITY Isolation Proof (mengine_app NOBYPASSRLS)', () => {
  const runtimePrisma = createRuntimePrismaClient(process.env.DATABASE_URL);

  beforeAll(async () => {
    await runtimePrisma.$connect();
  });

  afterAll(async () => {
    await runtimePrisma.$disconnect();
  });

  it('denies all tenant rows when app.current_company_id is unset', async () => {
    const rooms = await runtimePrisma.room.findMany();
    const contracts = await runtimePrisma.contractTreaty.findMany();
    const bills = await runtimePrisma.financeBill.findMany();
    const attendance = await runtimePrisma.hrAttendanceRecord.findMany();
    const feedbacks = await runtimePrisma.wechatLandlordFeedback.findMany();
    const listings = await runtimePrisma.wechatHouseListing.findMany();
    const meterRecords = await runtimePrisma.iotMeterRecord.findMany();
    const mediaAssets = await runtimePrisma.roomMediaAsset.findMany();
    const followUps = await runtimePrisma.roomFollowUpRecord.findMany();
    const memos = await runtimePrisma.roomMemoReminder.findMany();
    const depositRecords = await runtimePrisma.roomDepositRecord.findMany();
    const depts = await runtimePrisma.orgDepartment.findMany();
    const adminApps = await runtimePrisma.adminApprovalApplication.findMany();
    const jobDuties = await runtimePrisma.hrJobDuty.findMany();
    const outings = await runtimePrisma.hrOutingRecord.findMany();
    const warehouses = await runtimePrisma.hrWarehouse.findMany();
    const whItems = await runtimePrisma.hrWarehouseItem.findMany();
    const whTxs = await runtimePrisma.hrWarehouseTx.findMany();
    const wxAnnouncements = await runtimePrisma.wechatAnnouncement.findMany();
    const wxJoins = await runtimePrisma.wechatLandlordJoin.findMany();
    const wxReviews = await runtimePrisma.wechatSatisfactionReview.findMany();
    const couponCampaigns = await runtimePrisma.marketingCouponCampaign.findMany();
    const couponIssues = await runtimePrisma.marketingCouponIssue.findMany();
    const promoChannels = await runtimePrisma.marketingPromotionChannel.findMany();
    const promoListings = await runtimePrisma.marketingPromotionListing.findMany();
    const tenant58Orders = await runtimePrisma.marketingTenant58Order.findMany();
    const capitalSupervisions = await runtimePrisma.marketingCapitalSupervision.findMany();
    const bizOrders = await runtimePrisma.businessServiceOrder.findMany();
    const bizApps = await runtimePrisma.businessAppSubscription.findMany();
    const patrolRules = await runtimePrisma.patrolRule.findMany();
    const patrolTasks = await runtimePrisma.patrolTask.findMany();
    const verifyRecords = await runtimePrisma.propertyVerifyRecord.findMany();
    const hotelOrders = await runtimePrisma.hotelShortOrder.findMany();
    const butlerAssignments = await runtimePrisma.butlerAssignmentRecord.findMany();
    const suppliers = await runtimePrisma.supplier.findMany();
    const supplierWorkers = await runtimePrisma.supplierWorker.findMany();
    const decorateReports = await runtimePrisma.decorateReport.findMany();
    const propertyAssets = await runtimePrisma.propertyAsset.findMany();
    const goodsWorkOrders = await runtimePrisma.goodsWorkOrder.findMany();
    const handovers = await runtimePrisma.contractHandover.findMany();
    const handoverItems = await runtimePrisma.contractHandoverItem.findMany();
    const handoverReadings = await runtimePrisma.contractHandoverMeterReading.findMany();
    const checkoutDamageItems = await runtimePrisma.contractCheckoutDamageItem.findMany();
    expect(handovers).toEqual([]);
    expect(handoverItems).toEqual([]);
    expect(handoverReadings).toEqual([]);
    expect(checkoutDamageItems).toEqual([]);
    expect(rooms).toEqual([]);
    expect(contracts).toEqual([]);
    expect(bills).toEqual([]);
    expect(attendance).toEqual([]);
    expect(feedbacks).toEqual([]);
    expect(listings).toEqual([]);
    expect(meterRecords).toEqual([]);
    expect(mediaAssets).toEqual([]);
    expect(followUps).toEqual([]);
    expect(memos).toEqual([]);
    expect(depositRecords).toEqual([]);
    expect(depts).toEqual([]);
    expect(adminApps).toEqual([]);
    expect(jobDuties).toEqual([]);
    expect(outings).toEqual([]);
    expect(warehouses).toEqual([]);
    expect(whItems).toEqual([]);
    expect(whTxs).toEqual([]);
    expect(wxAnnouncements).toEqual([]);
    expect(wxJoins).toEqual([]);
    expect(wxReviews).toEqual([]);
    expect(couponCampaigns).toEqual([]);
    expect(couponIssues).toEqual([]);
    expect(promoChannels).toEqual([]);
    expect(promoListings).toEqual([]);
    expect(tenant58Orders).toEqual([]);
    expect(capitalSupervisions).toEqual([]);
    expect(bizOrders).toEqual([]);
    expect(bizApps).toEqual([]);
    expect(patrolRules).toEqual([]);
    expect(patrolTasks).toEqual([]);
    expect(verifyRecords).toEqual([]);
    expect(hotelOrders).toEqual([]);
    expect(butlerAssignments).toEqual([]);
    expect(suppliers).toEqual([]);
    expect(supplierWorkers).toEqual([]);
    expect(decorateReports).toEqual([]);
    expect(propertyAssets).toEqual([]);
    expect(goodsWorkOrders).toEqual([]);
  });

  it('isolates Demo Alpha from Demo Beta strictly inside transaction-local RLS context', async () => {
    const alphaRooms = await runInTenantTx(runtimePrisma, DEMO_IDS.companyAlpha, async (tx) => {
      return tx.room.findMany();
    });
    expect(alphaRooms.length).toBeGreaterThanOrEqual(8);
    expect(alphaRooms.every((r) => r.companyId === DEMO_IDS.companyAlpha)).toBe(true);

    // Phase 2 & Room 360 new tables strictly isolated across Alpha vs Beta
    const [alphaExt, betaExt] = await Promise.all([
      runInTenantTx(runtimePrisma, DEMO_IDS.companyAlpha, async (tx) => ({
        attendance: await tx.hrAttendanceRecord.count(),
        feedbacks: await tx.wechatLandlordFeedback.count(),
        listings: await tx.wechatHouseListing.count(),
        meterRecords: await tx.iotMeterRecord.count(),
        mediaAssets: await tx.roomMediaAsset.count(),
        followUps: await tx.roomFollowUpRecord.count(),
        memos: await tx.roomMemoReminder.count(),
        adminApps: await tx.adminApprovalApplication.count(),
        jobDuties: await tx.hrJobDuty.count(),
        outings: await tx.hrOutingRecord.count(),
        warehouses: await tx.hrWarehouse.count(),
        whItems: await tx.hrWarehouseItem.count(),
        whTxs: await tx.hrWarehouseTx.count(),
        wxAnnouncements: await tx.wechatAnnouncement.count(),
        wxJoins: await tx.wechatLandlordJoin.count(),
        wxReviews: await tx.wechatSatisfactionReview.count(),
        couponCampaigns: await tx.marketingCouponCampaign.count(),
        couponIssues: await tx.marketingCouponIssue.count(),
        promoChannels: await tx.marketingPromotionChannel.count(),
        promoListings: await tx.marketingPromotionListing.count(),
        tenant58Orders: await tx.marketingTenant58Order.count(),
        capitalSupervisions: await tx.marketingCapitalSupervision.count(),
        bizOrders: await tx.businessServiceOrder.count(),
        bizApps: await tx.businessAppSubscription.count(),
        patrolRules: await tx.patrolRule.count(),
        patrolTasks: await tx.patrolTask.count(),
        verifyRecords: await tx.propertyVerifyRecord.count(),
        hotelOrders: await tx.hotelShortOrder.count(),
        butlerAssignments: await tx.butlerAssignmentRecord.count(),
        suppliers: await tx.supplier.count(),
        supplierWorkers: await tx.supplierWorker.count(),
        decorateReports: await tx.decorateReport.count(),
        propertyAssets: await tx.propertyAsset.count(),
        goodsWorkOrders: await tx.goodsWorkOrder.count(),
      })),
      runInTenantTx(runtimePrisma, DEMO_IDS.companyBeta, async (tx) => ({
        attendance: await tx.hrAttendanceRecord.count(),
        feedbacks: await tx.wechatLandlordFeedback.count(),
        listings: await tx.wechatHouseListing.count(),
        meterRecords: await tx.iotMeterRecord.count(),
        mediaAssets: await tx.roomMediaAsset.count(),
        followUps: await tx.roomFollowUpRecord.count(),
        memos: await tx.roomMemoReminder.count(),
        adminApps: await tx.adminApprovalApplication.count(),
        jobDuties: await tx.hrJobDuty.count(),
        outings: await tx.hrOutingRecord.count(),
        warehouses: await tx.hrWarehouse.count(),
        whItems: await tx.hrWarehouseItem.count(),
        whTxs: await tx.hrWarehouseTx.count(),
        wxAnnouncements: await tx.wechatAnnouncement.count(),
        wxJoins: await tx.wechatLandlordJoin.count(),
        wxReviews: await tx.wechatSatisfactionReview.count(),
        couponCampaigns: await tx.marketingCouponCampaign.count(),
        couponIssues: await tx.marketingCouponIssue.count(),
        promoChannels: await tx.marketingPromotionChannel.count(),
        promoListings: await tx.marketingPromotionListing.count(),
        tenant58Orders: await tx.marketingTenant58Order.count(),
        capitalSupervisions: await tx.marketingCapitalSupervision.count(),
        bizOrders: await tx.businessServiceOrder.count(),
        bizApps: await tx.businessAppSubscription.count(),
        patrolRules: await tx.patrolRule.count(),
        patrolTasks: await tx.patrolTask.count(),
        verifyRecords: await tx.propertyVerifyRecord.count(),
        hotelOrders: await tx.hotelShortOrder.count(),
        butlerAssignments: await tx.butlerAssignmentRecord.count(),
        suppliers: await tx.supplier.count(),
        supplierWorkers: await tx.supplierWorker.count(),
        decorateReports: await tx.decorateReport.count(),
        propertyAssets: await tx.propertyAsset.count(),
        goodsWorkOrders: await tx.goodsWorkOrder.count(),
      })),
    ]);
    expect(alphaExt.attendance).toBeGreaterThanOrEqual(1);
    expect(alphaExt.feedbacks).toBeGreaterThanOrEqual(1);
    expect(alphaExt.listings).toBeGreaterThanOrEqual(1);
    expect(alphaExt.meterRecords).toBeGreaterThanOrEqual(1);
    expect(alphaExt.mediaAssets).toBeGreaterThanOrEqual(1);
    expect(alphaExt.followUps).toBeGreaterThanOrEqual(1);
    expect(alphaExt.memos).toBeGreaterThanOrEqual(1);
    expect(alphaExt.adminApps).toBeGreaterThanOrEqual(3);
    expect(alphaExt.jobDuties).toBeGreaterThanOrEqual(3);
    expect(alphaExt.outings).toBeGreaterThanOrEqual(2);
    expect(alphaExt.warehouses).toBeGreaterThanOrEqual(2);
    expect(alphaExt.whItems).toBeGreaterThanOrEqual(3);
    expect(alphaExt.whTxs).toBeGreaterThanOrEqual(2);
    expect(alphaExt.wxAnnouncements).toBeGreaterThanOrEqual(2);
    expect(alphaExt.wxJoins).toBeGreaterThanOrEqual(2);
    expect(alphaExt.wxReviews).toBeGreaterThanOrEqual(3);
    expect(alphaExt.couponCampaigns).toBeGreaterThanOrEqual(2);
    expect(alphaExt.couponIssues).toBeGreaterThanOrEqual(3);
    expect(alphaExt.promoChannels).toBeGreaterThanOrEqual(7);
    expect(alphaExt.promoListings).toBeGreaterThanOrEqual(4);
    expect(alphaExt.tenant58Orders).toBeGreaterThanOrEqual(3);
    expect(alphaExt.capitalSupervisions).toBeGreaterThanOrEqual(3);
    expect(alphaExt.bizOrders).toBeGreaterThanOrEqual(2);
    expect(alphaExt.bizApps).toBeGreaterThanOrEqual(4);
    expect(alphaExt.patrolRules).toBeGreaterThanOrEqual(2);
    expect(alphaExt.patrolTasks).toBeGreaterThanOrEqual(3);
    expect(alphaExt.verifyRecords).toBeGreaterThanOrEqual(3);
    expect(alphaExt.hotelOrders).toBeGreaterThanOrEqual(3);
    expect(alphaExt.butlerAssignments).toBeGreaterThanOrEqual(2);
    expect(alphaExt.suppliers).toBeGreaterThanOrEqual(2);
    expect(alphaExt.supplierWorkers).toBeGreaterThanOrEqual(2);
    expect(alphaExt.decorateReports).toBeGreaterThanOrEqual(2);
    expect(alphaExt.propertyAssets).toBeGreaterThanOrEqual(2);
    expect(alphaExt.goodsWorkOrders).toBeGreaterThanOrEqual(2);
    expect(betaExt).toEqual({
      attendance: 0,
      feedbacks: 0,
      listings: 0,
      meterRecords: 0,
      mediaAssets: 0,
      followUps: 0,
      memos: 0,
      adminApps: 0,
      jobDuties: 0,
      outings: 0,
      warehouses: 0,
      whItems: 0,
      whTxs: 0,
      wxAnnouncements: 0,
      wxJoins: 0,
      wxReviews: 0,
      couponCampaigns: 0,
      couponIssues: 0,
      promoChannels: 0,
      promoListings: 0,
      tenant58Orders: 0,
      capitalSupervisions: 0,
      bizOrders: 0,
      bizApps: 0,
      patrolRules: 0,
      patrolTasks: 0,
      verifyRecords: 0,
      hotelOrders: 0,
      butlerAssignments: 0,
      suppliers: 0,
      supplierWorkers: 0,
      decorateReports: 0,
      propertyAssets: 0,
      goodsWorkOrders: 0,
    });

    // Querying Demo Beta's room & dept UUID inside Demo Alpha's transaction MUST return null
    const crossRead = await runInTenantTx(runtimePrisma, DEMO_IDS.companyAlpha, async (tx) => {
      return tx.room.findUnique({ where: { id: DEMO_IDS.roomBetaWhole1 } });
    });
    expect(crossRead).toBeNull();
    const crossDeptRead = await runInTenantTx(runtimePrisma, DEMO_IDS.companyAlpha, async (tx) => {
      return tx.orgDepartment.findUnique({ where: { id: DEMO_IDS.deptBetaRoot } });
    });
    expect(crossDeptRead).toBeNull();

    // Querying Demo Alpha's M1 tables inside Demo Beta's transaction MUST return null
    const crossM1Read = await runInTenantTx(runtimePrisma, DEMO_IDS.companyBeta, async (tx) => ({
      butlerAssign: await tx.butlerAssignmentRecord.findUnique({ where: { id: EXT_IDS.butlerAssign1 } }),
      supplier: await tx.supplier.findUnique({ where: { id: EXT_IDS.m1Supplier1 } }),
      decorateReport: await tx.decorateReport.findUnique({ where: { id: EXT_IDS.decorateReport1 } }),
      asset: await tx.propertyAsset.findUnique({ where: { id: EXT_IDS.propertyAsset1 } }),
      goodsOrder: await tx.goodsWorkOrder.findUnique({ where: { id: EXT_IDS.goodsOrder1 } }),
    }));
    expect(crossM1Read).toEqual({
      butlerAssign: null,
      supplier: null,
      decorateReport: null,
      asset: null,
      goodsOrder: null,
    });

    // Global SECURITY DEFINER login helper enumerates both active memberships for multi-company admin
    const companies = await listUserCompaniesViaRlsHelper(runtimePrisma, DEMO_IDS.userAdmin);
    const ids = companies.map((c) => c.company_id);
    expect(ids).toContain(DEMO_IDS.companyAlpha);
    expect(ids).toContain(DEMO_IDS.companyBeta);
  });

  it('blocks UPDATE/DELETE on financial_audit_logs for mengine_app', async () => {
    const created = await runInTenantTx(runtimePrisma, DEMO_IDS.companyAlpha, async (tx) => {
      return tx.financialAuditLog.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          entityType: 'FinanceBill',
          entityId: DEMO_IDS.billAlphaPending,
          actionCode: 'RLS_IMMUTABILITY_CHECK',
          afterState: { ok: true },
        },
      });
    });

    await expect(
      runInTenantTx(runtimePrisma, DEMO_IDS.companyAlpha, async (tx) => {
        return tx.financialAuditLog.update({
          where: { id: created.id },
          data: { actionCode: 'TAMPERED' },
        });
      }),
    ).rejects.toThrow();

    await expect(
      runInTenantTx(runtimePrisma, DEMO_IDS.companyAlpha, async (tx) => {
        return tx.financialAuditLog.delete({
          where: { id: created.id },
        });
      }),
    ).rejects.toThrow();
  });

  it('rejects entrust_payout_orders violating 4-stage net conservation CHECK constraint', async () => {
    await expect(
      runInTenantTx(runtimePrisma, DEMO_IDS.companyAlpha, async (tx) => {
        return tx.entrustPayoutOrder.create({
          data: {
            companyId: DEMO_IDS.companyAlpha,
            financeFlowId: DEMO_IDS.flowAlphaPayable,
            walletId: DEMO_IDS.walletAlpha,
            storeId: DEMO_IDS.storePudong,
            orderNo: `DF-BAD-${Date.now()}`,
            publicTag: 'PRIVATE_PERSON',
            shouldAmount: '1000.00',
            platformFee: '50.00',
            channelFee: '10.00',
            // Wrong finalNetAmount (999 != 940) -> DB CHECK constraint must reject
            finalNetAmount: '999.00',
            payeeName: '测试约束',
            bankAccountEncrypted: 'v1:00',
            bankAccountMasked: '**** 0000',
            bankName: '示例银行',
          },
        });
      }),
    ).rejects.toThrow(/chk_entrust_payout_4stage_conservation|check constraint/i);
  });

  it('rejects cross-tenant WITH CHECK inserts on M1 tables when companyId mismatches RLS context', async () => {
    await expect(
      runInTenantTx(runtimePrisma, DEMO_IDS.companyAlpha, async (tx) => {
        return tx.decorateReport.create({
          data: {
            companyId: DEMO_IDS.companyBeta,
            reportNo: `ZX-RLS-${Date.now()}`,
            roomAddress: '跨租户越权写入测试',
          },
        });
      }),
    ).rejects.toThrow(/row-level security policy/i);

    await expect(
      runInTenantTx(runtimePrisma, DEMO_IDS.companyAlpha, async (tx) => {
        return tx.butlerAssignmentRecord.create({
          data: {
            companyId: DEMO_IDS.companyBeta,
            targetScope: 'HOUSING',
            businessType: 'WHOLE',
            housingId: DEMO_IDS.housingAlphaWhole,
            creatorMemberId: DEMO_IDS.memberAlphaAdmin,
          },
        });
      }),
    ).rejects.toThrow(/row-level security policy/i);
  });

  it('verifies every non-global table in public schema has ENABLE + FORCE ROW LEVEL SECURITY and >=1 policy', async () => {
    const rows = await runtimePrisma.$queryRaw<
      Array<{
        table_name: string;
        rls_enabled: boolean;
        rls_forced: boolean;
        policy_count: number;
      }>
    >`
      SELECT
        c.relname AS table_name,
        c.relrowsecurity AS rls_enabled,
        c.relforcerowsecurity AS rls_forced,
        COUNT(p.policyname)::int AS policy_count
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_policies p ON p.schemaname = n.nspname AND p.tablename = c.relname
      WHERE n.nspname = 'public'
        AND c.relkind = 'r'
      GROUP BY c.relname, c.relrowsecurity, c.relforcerowsecurity
      ORDER BY c.relname;
    `;

    const globalTables = new Set([
      'user_accounts',
      'refresh_sessions',
      'platform_permission_catalog',
      'platform_iot_brands',
    ]);
    // Prisma Migrate bookkeeping. It has no company_id and must stay unreachable
    // from mengine_app (the baseline migration revokes its grants).
    const infrastructureTables = new Set(['_prisma_migrations']);

    expect(rows.length).toBeGreaterThanOrEqual(90);
    for (const row of rows) {
      if (infrastructureTables.has(row.table_name)) {
        expect(row.rls_enabled, `${row.table_name} is migration history, not a tenant table`).toBe(false);
        continue;
      }
      if (globalTables.has(row.table_name)) {
        expect(row.rls_enabled).toBe(false);
      } else {
        expect(row.rls_enabled, `${row.table_name} missing ENABLE ROW LEVEL SECURITY`).toBe(true);
        expect(row.rls_forced, `${row.table_name} missing FORCE ROW LEVEL SECURITY`).toBe(true);
        expect(row.policy_count, `${row.table_name} missing RLS policy`).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it('enforces M1 CHECK constraints on butler_assignment_records, goods_work_orders, decorate_reports, and property_assets', async () => {
    await expect(
      runInTenantTx(runtimePrisma, DEMO_IDS.companyAlpha, async (tx) => {
        return tx.butlerAssignmentRecord.create({
          data: {
            companyId: DEMO_IDS.companyAlpha,
            targetScope: 'ROOM',
            businessType: 'JOINT',
            housingId: DEMO_IDS.housingAlphaJoint,
            roomId: null, // Invalid: ROOM scope requires roomId
            creatorMemberId: DEMO_IDS.memberAlphaAdmin,
          },
        });
      }),
    ).rejects.toThrow(/chk_butler_assign_scope|check constraint/i);

    await expect(
      runInTenantTx(runtimePrisma, DEMO_IDS.companyAlpha, async (tx) => {
        return tx.goodsWorkOrder.create({
          data: {
            companyId: DEMO_IDS.companyAlpha,
            orderNo: `WP-BAD-${Date.now()}`,
            roomAddress: '明擎青年社区 301室',
            operationType: 'ADD_ITEM',
            channelSource: 'CENTRALIZED_PURCHASE',
            itemName: '测试物品',
            quantity: 0, // Invalid: quantity must be > 0
          },
        });
      }),
    ).rejects.toThrow(/chk_goods_work_order_bounds|check constraint/i);

    await expect(
      runInTenantTx(runtimePrisma, DEMO_IDS.companyAlpha, async (tx) => {
        return tx.decorateReport.create({
          data: {
            companyId: DEMO_IDS.companyAlpha,
            reportNo: `ZX-BAD-${Date.now()}`,
            roomAddress: '明擎青年社区 302室',
            decorateStatus: 'BOGUS_STATUS',
          },
        });
      }),
    ).rejects.toThrow(/chk_decorate_report_bounds|check constraint/i);

    await expect(
      runInTenantTx(runtimePrisma, DEMO_IDS.companyAlpha, async (tx) => {
        return tx.propertyAsset.create({
          data: {
            companyId: DEMO_IDS.companyAlpha,
            assetCode: `ZC-BAD-${Date.now()}`,
            assetName: '测试资产',
            categoryCode: 'FURNITURE',
            quantity: 0, // Invalid: quantity must be > 0
            unitPrice: '100.00',
            totalValue: '0.00',
          },
        });
      }),
    ).rejects.toThrow(/chk_property_asset_bounds|check constraint/i);
  });
});

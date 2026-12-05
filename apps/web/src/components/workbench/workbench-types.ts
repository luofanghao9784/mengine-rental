import type { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';

interface MonthForecast {
  month: string;
  label: string;
  byTradeDate: number | typeof REDACTED_MONEY;
  byValidDate: number | typeof REDACTED_MONEY;
}

export interface MonthlyPerfPoint {
  month: string;
  label: string;
  newCount: number;
  renewCount: number;
}

export interface AgingBucketData {
  totalAmount: string;
  todayAmount: string;
  d1_3Amount: string;
  d4_10Amount: string;
  d10plusAmount: string;
}

export interface HomepageSettingsData {
  financeReminderEnabled: boolean;
  financeReminderPositionIds: string[];
  vacancyReminderEnabled: boolean;
  vacancyReminderPositionIds: string[];
  lockScreenEnabled: boolean;
  lockScreenCountdownSec: number;
  forceTodoPopupEnabled: boolean;
  bossDataScope: 'ALL' | 'VISIBLE_ROOMS' | 'SELF_ONLY';
  financeDataScope: 'ALL' | 'VISIBLE_ROOMS' | 'SELF_ONLY';
  salesStatsModes: Array<'BY_BUTLER' | 'SELF_IN' | 'SELF_OUT' | 'NONE'>;
  salesSeeAllExpiring: boolean;
}

export interface WorkbenchSavedView {
  id: string;
  viewKey: string;
  viewName: string;
  scope: 'PERSONAL' | 'COMPANY';
  roleType: 'boss' | 'finance' | 'sales';
  selectedCardIds: string[];
  cardOrder: string[];
  futureRecvDays: number;
  futurePayDays: number;
  isDefault: boolean;
}

export interface WorkbenchOverviewData {
  meta: {
    role: 'boss' | 'finance' | 'sales';
    todayStr: string;
    futureRecvDays: number;
    futurePayDays: number;
  };
  kpis: {
    dueReceivableAmount: string;
    duePayableAmount: string;
    futureReceivableAmount: string;
    futurePayableAmount: string;
    overdueTenantDebtAmount: string;
    overdueLandlordDebtAmount: string;
    expiredTenantCount: number;
    expiredLandlordCount: number;
    todayExpireTenantCount: number;
    todayExpireLandlordCount: number;
    future30dExpireTenantCount: number;
    future30dExpireLandlordCount: number;
  };
  housingOverview: {
    validCount: number;
    frozenCount: number;
    wholeCount: number;
    jointCount: number;
    centralizedCount: number;
    roomStateCounts: {
      VACANT: number;
      RESERVED: number;
      LEASED: number;
      EXPIRED: number;
      FROZEN: number;
      DIRTY: number;
      CONFIGURING: number;
    };
    landlordStateCounts: {
      active: number;
      willExpire: number;
      expired: number;
      toBeSigned: number;
    };
    layoutDistribution: Array<{ label: string; count: number }>;
    tagDistribution: Array<{ label: string; count: number }>;
    missingStats: {
      missingPriceCount: number;
      missingLowPriceCount: number;
      missingDeliveryCount: number;
      missingLandlordContractCount: number;
    };
    reserveStats: {
      housingsTotal: number;
      housingsPending: number;
      housingsApproved: number;
      housingsPrivate: number;
      housingsPublic: number;
      todayAdded: number;
      monthAdded: number;
      customersTotal: number;
      customersFollowing: number;
    };
  };
  occupancy: {
    occupancyRate: number;
    monthlyVacancyRate: number | null;
    byBiz: {
      WHOLE: { total: number; leased: number; rate: number };
      JOINT: { total: number; leased: number; rate: number };
      CENTRALIZED: { total: number; leased: number; rate: number };
    };
  };
  rentSpreadAndRenewal: {
    avgRentSpread: string;
    byBizSpread: { WHOLE: string; JOINT: string; CENTRALIZED: string };
    renewalRate: number;
    byBizRenewal: {
      WHOLE: { shouldCheckout: number; renewed: number; rate: number };
      JOINT: { shouldCheckout: number; renewed: number; rate: number };
      CENTRALIZED: { shouldCheckout: number; renewed: number; rate: number };
    };
  };
  contracts: {
    tenant: { toBeSigned: number; active: number; willExpire: number; expired: number; total: number };
    landlord: { toBeSigned: number; active: number; willExpire: number; expired: number; total: number };
    future4MonthsTenantExpiry: Array<{ month: string; label: string; count: number }>;
    future4MonthsLandlordExpiry: Array<{ month: string; label: string; count: number }>;
    tenantRenewalPeriods: { today: number; week: number; month: number };
    landlordRemainingTerm: { lt3m: number; m3_6: number; m6_12: number; gt12m: number };
    tenantIntention: { following: number; booked: number; converted: number; lost: number };
  };
  residualValueAndDebt: {
    residualValue: string;
    byBizResidual: { WHOLE: string; JOINT: string; CENTRALIZED: string };
    liability: string;
    byBizLiability: { WHOLE: string; JOINT: string; CENTRALIZED: string };
  };
  performance: {
    last6MonthsOut: { byContractStart: MonthlyPerfPoint[]; byCreatedAt: MonthlyPerfPoint[] };
    last6MonthsIn: { byContractStart: MonthlyPerfPoint[]; byCreatedAt: MonthlyPerfPoint[] };
    last12MonthsOut: { byContractStart: MonthlyPerfPoint[]; byCreatedAt: MonthlyPerfPoint[] };
    last12MonthsIn: { byContractStart: MonthlyPerfPoint[]; byCreatedAt: MonthlyPerfPoint[] };
    personalLast6MonthsOut: { byContractStart: MonthlyPerfPoint[]; byCreatedAt: MonthlyPerfPoint[] };
    personalLast6MonthsIn: { byContractStart: MonthlyPerfPoint[]; byCreatedAt: MonthlyPerfPoint[] };
    storeLast6MonthsOut: { byContractStart: MonthlyPerfPoint[]; byCreatedAt: MonthlyPerfPoint[] };
    storeLast6MonthsIn: { byContractStart: MonthlyPerfPoint[]; byCreatedAt: MonthlyPerfPoint[] };
    currentCompany: {
      newOut: { today: number; week: number; month: number };
      newIn: { today: number; week: number; month: number };
      newDeposit: { today: number; current: number };
      tenantRenew: { today: number; week: number; month: number };
    };
    personal: {
      newOut: { today: number; week: number; month: number };
      newIn: { today: number; week: number; month: number };
      newDeposit: { today: number; week: number; month: number };
    };
    salesmanRanking: Array<{
      memberId: string;
      displayName: string;
      tenantDeals: number;
      landlordDeals: number;
      renewDeals: number;
      totalRent: string;
    }>;
  };
  smartDevices: {
    SMART_LOCK: { total: number; online: number; offline: number; lowBattery: number };
    ELECTRICITY_METER: { total: number; poweredOn: number; poweredOff: number; offline: number; lowBattery: number };
    COLD_WATER_METER: { total: number; online: number; offline: number; lowWater: number };
    HOT_WATER_METER: { total: number; online: number; offline: number; lowWater: number };
  };
  vacancy: {
    totalVacant: number;
    byBiz: { WHOLE: number; JOINT: number; CENTRALIZED: number };
    buckets: { d0_7: number; d8_15: number; d16_30: number; d30plus: number };
    last6MonthsLoss: Array<{ month: string; label: string; amount: number }>;
    totalLossAmount: string;
    vacantRoomsList: Array<{
      roomId: string;
      address: string;
      businessType: string;
      pricingAmount: string;
      vacantDays: number | null;
      butlerName: string;
      leaseState: string;
    }>;
  };
  financeAnalytics: {
    monthReceivable: { total: string; settled: string; unsettled: string; badDebt: string };
    monthPayable: { total: string; settled: string; unsettled: string; badDebt: string };
    dueReceivableAging: AgingBucketData;
    duePayableAging: AgingBucketData;
    overdueTenantAging: AgingBucketData;
    overdueLandlordAging: AgingBucketData;
    future4DaysRecv: { total: string; days: Array<{ label: string; date: string; amount: string }> };
    future4DaysPay: { total: string; days: Array<{ label: string; date: string; amount: string }> };
    future4MonthsRecv: MonthForecast[];
    future4MonthsPay: MonthForecast[];
    depositStats: { tenantDepositHeld: string; landlordDepositPaid: string; earnestTotal: string; earnestBillCount: number };
    flowStats: { totalCount: number; incomeAmount: string; payoutAmount: string; netFlowAmount: string };
    profitStats: { totalIncome: string; totalExpense: string; netProfit: string };
    avgFreeRentDays: number;
    reminderLists: {
      dueRecv: Array<Record<string, unknown>>;
      duePay: Array<Record<string, unknown>>;
      futureRecv: Array<Record<string, unknown>>;
      futurePay: Array<Record<string, unknown>>;
      overdueTenant: Array<Record<string, unknown>>;
      expiredTenant: Array<Record<string, unknown>>;
      todayExpireTenant: Array<Record<string, unknown>>;
      future30dTenant: Array<Record<string, unknown>>;
    };
  };
  customerAndAfterSales: {
    tenantTerms: { within6m: number; months6_12: number; over12m: number };
    landlordTerms: { within6m: number; months6_12: number; over12m: number };
    tenantSources: Array<{ label: string; count: number }>;
    landlordSources: Array<{ label: string; count: number }>;
    repairStatus: Array<{ label: string; count: number }>;
    cleaningStatus: Array<{ label: string; count: number }>;
    repairTypes: Array<{ label: string; count: number }>;
    cleaningTypes: Array<{ label: string; count: number }>;
    wechatStats: { complainsTotal: number; complainsOpen: number; listingsOnline: number; listingsTotal: number };
    patrolTasks: { total: number; pending: number };
    businessApprovals: { total: number; pending: number; approved: number };
  };
  todos: {
    unreadCount: number;
    unread: Array<{
      id: string;
      source: 'ALERT' | 'MEMO';
      typeLabel: string;
      title: string;
      amount: string | null;
      createdAt: string;
      isRead: boolean;
      roomId: string | null;
    }>;
    read: Array<{
      id: string;
      source: 'ALERT' | 'MEMO';
      typeLabel: string;
      title: string;
      amount: string | null;
      createdAt: string;
      isRead: boolean;
      roomId: string | null;
    }>;
  };
  announcements: Array<{
    id: string;
    title: string;
    content: string;
    isPinned: boolean;
    publisherName: string;
    publishedAt: string;
  }>;
  homeSettings: HomepageSettingsData;
}

export type ReminderTabKey =
  | 'dueRecv'
  | 'duePay'
  | 'futureRecv'
  | 'futurePay'
  | 'overdueTenant'
  | 'expiredTenant'
  | 'todayExpireTenant'
  | 'future30dTenant';

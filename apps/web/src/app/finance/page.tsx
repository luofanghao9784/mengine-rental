'use client';

import React, { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Banknote,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Columns3,
  Download,
  Edit3,
  Layers,
  Plus,
  RotateCcw,
  Search,
  Send,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { AUTH_CODES } from '@mengine/contracts';
import { AppShell } from '@/components/app-shell';
import { useWorkStores } from '@/lib/work-stores';
import { useAuth } from '@/components/auth-provider';
import { MwSelect } from '@/components/mw-select';
import { QftDetailModal } from '@/components/qft-detail-modal';
import { QftPagination } from '@/components/qft-pagination';
import { apiDownloadFile, apiRequest } from '@/lib/api';
import { normalizeMoneyInput } from '@/lib/format';
import {
  BILL_STATUS_BADGES,
  BUSINESS_TYPE_LABELS,
  FLOW_STAGE_BADGES,
  INVOICE_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  PAYOUT_STATUS_BADGES,
  READ_SYNC_LABELS,
} from '@/lib/labels';

const BILL_SOURCE_LABELS: Record<string, string> = {
  CONTRACT_CYCLE: '合同周期',
  DEPOSIT_EARNEST: '定金',
  CHECKOUT_SETTLEMENT: '退房结算',
  WORK_ORDER: '工单维修',
  UTILITY_METER: '水电抄表',
  MANUAL_ENTRY: '手工记账',
  OTHER_INCOME_EXPEND: '其他收支',
};

const COST_BEARING_LABELS: Record<string, string> = {
  TENANT: '租客',
  LANDLORD: '房东',
  COMPANY: '公司',
  SHARED: '分摊',
};

const FEE_LEVEL1_LABELS: Record<string, string> = {
  RENT: '租金类',
  rent: '租金类',
  DEPOSIT: '押金类',
  deposit: '押金类',
  UTILITY: '水电燃气',
  utility: '水电燃气',
  SERVICE: '服务杂费',
  service: '服务杂费',
  COMPENSATION: '违约赔付',
  compensation: '违约赔付',
  OTHER: '其他费用',
  other: '其他费用',
};

interface BillRow {
  id: string;
  billCode: string;
  storeId?: string | null;
  storeName?: string | null;
  houseCode?: string | null;
  areaName?: string | null;
  businessType?: string | null;
  salesmanName?: string | null;
  butlerName?: string | null;
  sourceType?: string;
  tradeDirection: 'RECEIVABLE' | 'PAYABLE';
  counterpartyName: string;
  propertyAddressSnapshot: string | null;
  billTerm: string | null;
  billPeriodStart?: string | null;
  billPeriodEnd?: string | null;
  tradeDate: string;
  receivableAmount: string;
  realAmount: string;
  debtAmount: string;
  lateFeeAmount: string;
  billStatus: string;
  syncStatus: string;
  isOverdue: boolean;
  overdueDays: number;
  isBadDebt?: boolean;
  isFrozen?: boolean;
  remark?: string | null;
  version: number;
}

interface BillDetail extends BillRow {
  store?: { storeName?: string | null } | null;
  housing?: { houseCode?: string | null; community?: { name?: string | null; areaName?: string | null } | null } | null;
  salesman?: { displayName?: string | null } | null;
  butler?: { displayName?: string | null } | null;
  items: Array<{
    id: string;
    billItemCode: string;
    level1Code: string;
    level2Code: string;
    subjectName?: string | null;
    remark?: string | null;
    amount: string;
    realAmount: string;
    couponMoney: string;
    earnestMoney: string;
    discountMoney: string;
    rentFreeMoney: string;
    lateMoney: string;
    costBearingParty: string;
  }>;
  flows?: Array<{
    id: string;
    serialNumber: string;
    tradeDirection: 'RECEIVABLE' | 'PAYABLE';
    paymentMethodCode: string;
    allocatedAmount: string;
    finalAuditStatus: string;
    isReversed: boolean;
    transactionAt: string;
  }>;
}

interface FlowRow {
  id: string;
  serialNumber: string;
  storeId?: string;
  storeName?: string | null;
  walletName?: string | null;
  houseCode?: string | null;
  sourceType?: string | null;
  counterpartyName?: string | null;
  propertyAddress?: string | null;
  billTradeDate?: string | null;
  tradeDirection: 'RECEIVABLE' | 'PAYABLE';
  paymentMethodCode: string;
  natureCode: string;
  tradeAmount: string;
  auditStatus: string;
  reviewStatus: string;
  cashierStatus: string;
  finalAuditStatus: string;
  ledgerStatus: string;
  isReversed: boolean;
  remark?: string | null;
  transactionAt: string;
  createdAt?: string;
  linkedBills?: Array<{
    billId: string;
    billCode: string;
    counterpartyName: string;
    propertyAddressSnapshot: string | null;
  }>;
  itemDetails?: Array<{
    subjectName: string;
    level1Code: string;
    level2Code: string;
    remark: string | null;
    allocatedAmount: string;
  }>;
  version: number;
}

interface PayoutRow {
  id: string;
  orderNo: string;
  batchNo: string | null;
  financeFlowId: string;
  storeName?: string | null;
  publicTag?: string;
  merchantNo?: string | null;
  shouldAmount: string;
  platformFee: string;
  channelFee: string;
  finalNetAmount: string;
  payeeName: string;
  bankAccountMasked: string;
  bankName?: string;
  orderStatus: string;
  channelRetMsg?: string | null;
  actualPaidAt?: string | null;
  createdAt?: string;
}

interface InvoiceRow {
  id: string;
  invoiceNo: string | null;
  invoiceType?: string;
  businessType?: string | null;
  buyerTitle: string;
  buyerTaxNo: string;
  invoiceAmount: string;
  invoiceStatus: string;
  createdAt?: string;
  issuedAt?: string | null;
}

type FinanceTab = 'bills' | 'flows' | 'reversals' | 'arrears' | 'plan' | 'payouts' | 'wallets';
type BillQuickFilter = 'ALL' | 'RECEIVABLE' | 'PAYABLE' | 'PENDING_RECV' | 'PENDING_PAY' | 'OVERDUE' | 'PAID_RECV' | 'PAID_PAY' | 'UNSETTLED';

const DEFAULT_BILL_COLUMNS: Array<{ key: string; label: string; visible: boolean }> = [
  { key: 'houseCode', label: '房源编号', visible: true },
  { key: 'storeName', label: '店面', visible: true },
  { key: 'areaName', label: '区域', visible: true },
  { key: 'businessType', label: '业务类型', visible: true },
  { key: 'propertyAddress', label: '物业地址', visible: true },
  { key: 'sourceType', label: '账单来源', visible: true },
  { key: 'counterpartyName', label: '收付款人', visible: true },
  { key: 'tradeDate', label: '应收付日', visible: true },
  { key: 'billTerm', label: '缴费次数', visible: true },
  { key: 'billPeriod', label: '账单周期', visible: true },
  { key: 'lateFeeAmount', label: '逾期费用', visible: true },
  { key: 'receivableAmount', label: '应收付金额', visible: true },
  { key: 'realAmount', label: '实收付金额', visible: true },
  { key: 'billStatus', label: '收付状态', visible: true },
];

function FinanceContent() {
  const { profile, hasPermission } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();

  const urlTab = (searchParams.get('tab') || 'bills') as FinanceTab;
  const [tab, setTab] = useState<FinanceTab>(urlTab);
  useEffect(() => {
    setTab(urlTab);
    setPage(1);
  }, [urlTab]);

  const [quickFilter, setQuickFilter] = useState<BillQuickFilter>('ALL');
  const [keyword, setKeyword] = useState('');
  const [storeFilter, setStoreFilter] = useState('');
  const [businessTypeFilter, setBusinessTypeFilter] = useState('');
  const [sourceTypeFilter, setSourceTypeFilter] = useState('');
  const [salesmanFilter, setSalesmanFilter] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [billViewMode, setBillViewMode] = useState<'summary' | 'items'>('summary');
  const [flowViewMode, setFlowViewMode] = useState<'summary' | 'items'>('summary');
  const [flowDirectionFilter, setFlowDirectionFilter] = useState<'' | 'RECEIVABLE' | 'PAYABLE'>('');
  const [flowMethodFilter, setFlowMethodFilter] = useState('');
  const [flowAuditFilter, setFlowAuditFilter] = useState('');
  const [summaryExpanded, setSummaryExpanded] = useState(false);
  const [billColumns, setBillColumns] = useState(DEFAULT_BILL_COLUMNS);
  const [billColModalOpen, setBillColModalOpen] = useState(false);
  const [selectedFlowIds, setSelectedFlowIds] = useState<string[]>([]);

  const [arrearsSubTab, setArrearsSubTab] = useState<'OTHER_TO_US' | 'US_TO_OTHER' | 'INTER_BRANCH'>('OTHER_TO_US');
  const [arrearsStatusFilter, setArrearsStatusFilter] = useState<'ALL' | 'UNPAID' | 'BAD_DEBT'>('ALL');
  const [arrearsCounterparty, setArrearsCounterparty] = useState<string>('');
  const [planHousingFilter, setPlanHousingFilter] = useState<string>('true');
  const [payoutSubTab, setPayoutSubTab] = useState<'BILL_BATCH' | 'FILE_BATCH' | 'ENTRUST'>('BILL_BATCH');
  const [payoutStoreFilter, setPayoutStoreFilter] = useState('');
  const [payoutPayeeFilter, setPayoutPayeeFilter] = useState('');
  const [payoutBankFilter, setPayoutBankFilter] = useState('');
  const [walletSubTab, setWalletSubTab] = useState<'invoices' | 'wallets'>('invoices');

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [selectedBillIds, setSelectedBillIds] = useState<string[]>([]);
  const [batchSettleOpen, setBatchSettleOpen] = useState(false);
  const [batchSettleForm, setBatchSettleForm] = useState({
    paymentMethodCode: 'wechat_pay',
    transactionAt: new Date().toISOString().slice(0, 16),
  });
  const [billDetailId, setBillDetailId] = useState<string | null>(null);
  const [billDetailTab, setBillDetailTab] = useState<'info' | 'items' | 'flows'>('info');
  const [flowDetail, setFlowDetail] = useState<FlowRow | null>(null);
  const [flowDetailTab, setFlowDetailTab] = useState<'basic' | 'items' | 'audit'>('basic');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const [settleTarget, setSettleTarget] = useState<BillRow | null>(null);
  const [settleAmount, setSettleAmount] = useState('');
  const [settleMethod, setSettleMethod] = useState('wechat_pay');
  const [settleEvidenceUrl, setSettleEvidenceUrl] = useState('');

  const [editBillTarget, setEditBillTarget] = useState<BillRow | null>(null);
  const [editBillForm, setEditBillForm] = useState({
    receivableAmount: '',
    tradeDate: '',
    remark: '',
    isBadDebt: false,
    isFrozen: false,
  });
  const [deleteBillTarget, setDeleteBillTarget] = useState<BillRow | null>(null);
  const [deleteBillReason, setDeleteBillReason] = useState('录入重复/费用科目有误');
  const [billActionMenu, setBillActionMenu] = useState<{ bill: BillRow; x: number; y: number } | null>(null);

  useEffect(() => {
    if (!billActionMenu) return;
    const close = () => setBillActionMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [billActionMenu]);

  const [walletOpen, setWalletOpen] = useState(false);
  const [walletForm, setWalletForm] = useState({
    legalSubjectId: '',
    walletName: '',
    motherMerchantNo: 'MCH-MOTHER-001',
    sonMerchantNo: '',
    isLedgerEnabled: true,
  });

  const [createBillOpen, setCreateBillOpen] = useState(false);
  const [billCreateForm, setBillCreateForm] = useState({
    tradeDirection: 'RECEIVABLE' as 'RECEIVABLE' | 'PAYABLE',
    counterpartyType: 'TENANT' as 'TENANT' | 'LANDLORD' | 'OTHER',
    counterpartyName: '手工记账对象',
    propertyAddressSnapshot: '',
    feeSubjectId: '',
    amount: '300.00',
    tradeDate: new Date().toISOString().slice(0, 10),
    billPeriodStart: new Date().toISOString().slice(0, 10),
    billPeriodEnd: new Date().toISOString().slice(0, 10),
    settleImmediately: false,
    paymentMethodCode: 'wechat_pay',
    remark: '物业代垫费用',
  });

  const [importModalKind, setImportModalKind] = useState<null | 'bills' | 'flowRemarks' | 'payouts'>(null);
  const [importUploading, setImportUploading] = useState(false);
  const [importResult, setImportResult] = useState<{
    summary: string;
    errors?: Array<{ rowNo: number; message: string }>;
    notFound?: string[];
  } | null>(null);

  const [reverseTarget, setReverseTarget] = useState<FlowRow | null>(null);
  const [reverseReason, setReverseReason] = useState('收付方式录入错误，需红冲重核');

  const [payoutOpen, setPayoutOpen] = useState(false);
  const [payoutForm, setPayoutForm] = useState({
    financeFlowId: '',
    walletId: '',
    shouldAmount: '1000.00',
    platformFee: '5.00',
    channelFee: '3.00',
    payeeName: '示例房东收款人',
    bankAccountNo: '6222021001112228888',
    bankName: '中国工商银行',
  });

  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [invoiceForm, setInvoiceForm] = useState({
    buyerTitle: '示例科技有限公司',
    buyerTaxNo: '91310000MA1DEMO001',
    invoiceType: '电子普通发票',
    invoiceAmount: '2800.00',
  });

  const { data: stores } = useWorkStores();

  const { data: orgMembers } = useQuery({
    queryKey: ['finance-members', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<{ id: string; displayName: string }[]>('/api/v1/org/members?pageSize=100')).data,
  });

  const billQueryString = useMemo(() => {
    const qs = new URLSearchParams({ pageSize: '100' });
    if (storeFilter) qs.set('storeId', storeFilter);
    if (businessTypeFilter) qs.set('businessType', businessTypeFilter);
    if (sourceTypeFilter) qs.set('sourceType', sourceTypeFilter);
    if (salesmanFilter) qs.set('salesmanMemberId', salesmanFilter);
    if (startDate) qs.set('startDate', startDate);
    if (endDate) qs.set('endDate', endDate);
    return qs.toString();
  }, [storeFilter, businessTypeFilter, sourceTypeFilter, salesmanFilter, startDate, endDate]);

  const { data: billsRaw } = useQuery({
    queryKey: ['finance-bills', profile?.companyId, billQueryString],
    enabled: Boolean(profile && tab === 'bills'),
    queryFn: async () => (await apiRequest<BillRow[]>(`/api/v1/finance/bills?${billQueryString}`)).data,
  });

  const bills = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    const base = (billsRaw || []).filter((b) => {
      if (!kw) return true;
      return (
        b.billCode.toLowerCase().includes(kw) ||
        b.counterpartyName.toLowerCase().includes(kw) ||
        (b.houseCode || '').toLowerCase().includes(kw) ||
        (b.propertyAddressSnapshot || '').toLowerCase().includes(kw)
      );
    });
    if (quickFilter === 'RECEIVABLE') return base.filter((b) => b.tradeDirection === 'RECEIVABLE');
    if (quickFilter === 'PAYABLE') return base.filter((b) => b.tradeDirection === 'PAYABLE');
    if (quickFilter === 'PENDING_RECV') return base.filter((b) => b.tradeDirection === 'RECEIVABLE' && Number(b.debtAmount) > 0);
    if (quickFilter === 'PENDING_PAY') return base.filter((b) => b.tradeDirection === 'PAYABLE' && Number(b.debtAmount) > 0);
    if (quickFilter === 'OVERDUE') return base.filter((b) => b.billStatus === 'OVERDUE' || b.isOverdue);
    if (quickFilter === 'PAID_RECV') return base.filter((b) => b.tradeDirection === 'RECEIVABLE' && b.billStatus === 'SETTLED');
    if (quickFilter === 'PAID_PAY') return base.filter((b) => b.tradeDirection === 'PAYABLE' && b.billStatus === 'SETTLED');
    if (quickFilter === 'UNSETTLED') return base.filter((b) => Number(b.debtAmount) > 0 && b.billStatus !== 'CANCELLED');
    return base;
  }, [billsRaw, quickFilter, keyword]);

  const { data: billDetail } = useQuery({
    queryKey: ['finance-bill-detail', billDetailId],
    enabled: Boolean(billDetailId),
    queryFn: async () => (await apiRequest<BillDetail>(`/api/v1/finance/bills/${billDetailId}`)).data,
  });

  const { data: feeSubjects } = useQuery({
    queryKey: ['fee-subjects', profile?.companyId],
    enabled: Boolean(profile && createBillOpen),
    queryFn: async () =>
      (await apiRequest<{ id: string; groupCode: string; subjectCode: string; subjectName: string }[]>('/api/v1/finance/fee-subjects')).data,
  });

  const flowQueryString = useMemo(() => {
    const qs = new URLSearchParams({ pageSize: '100' });
    if (tab === 'reversals') qs.set('natureCode', 'REVERSAL');
    if (storeFilter) qs.set('storeId', storeFilter);
    if (flowDirectionFilter) qs.set('tradeDirection', flowDirectionFilter);
    if (flowMethodFilter) qs.set('paymentMethodCode', flowMethodFilter);
    if (flowAuditFilter) qs.set('finalAuditStatus', flowAuditFilter);
    if (keyword.trim()) qs.set('keyword', keyword.trim());
    if (startDate) qs.set('startDate', startDate);
    if (endDate) qs.set('endDate', endDate);
    return qs.toString();
  }, [tab, storeFilter, flowDirectionFilter, flowMethodFilter, flowAuditFilter, keyword, startDate, endDate]);

  const { data: flows } = useQuery({
    queryKey: ['finance-flows', profile?.companyId, flowQueryString],
    enabled: Boolean(
      profile && (tab === 'flows' || tab === 'reversals' || payoutOpen) && hasPermission(AUTH_CODES.FINANCE_FLOW_VIEW),
    ),
    queryFn: async () => (await apiRequest<FlowRow[]>(`/api/v1/finance/flows?${flowQueryString}`)).data,
  });

  const { data: payouts } = useQuery({
    queryKey: ['finance-payouts', profile?.companyId, payoutStoreFilter],
    enabled: Boolean(profile && tab === 'payouts' && hasPermission(AUTH_CODES.FINANCE_PAYOUT_MANAGE)),
    queryFn: async () => (await apiRequest<PayoutRow[]>(`/api/v1/finance/payouts?pageSize=100${payoutStoreFilter ? `&storeId=${payoutStoreFilter}` : ''}`)).data,
  });

  const { data: payoutSummary } = useQuery({
    queryKey: ['finance-payout-summary', profile?.companyId, payoutStoreFilter],
    enabled: Boolean(profile && tab === 'payouts' && hasPermission(AUTH_CODES.FINANCE_PAYOUT_MANAGE)),
    queryFn: async () =>
      (
        await apiRequest<{
          totalCount: number;
          totalShouldAmount: string;
          totalPlatformFee: string;
          totalChannelFee: string;
          totalFinalNetAmount: string;
        }>(`/api/v1/finance/payouts/summary${payoutStoreFilter ? `?storeId=${payoutStoreFilter}` : ''}`)
      ).data,
  });

  const { data: wallets } = useQuery({
    queryKey: ['finance-wallets', profile?.companyId],
    enabled: Boolean(profile && (tab === 'wallets' || payoutOpen) && hasPermission(AUTH_CODES.FINANCE_PAYOUT_MANAGE)),
    queryFn: async () =>
      (
        await apiRequest<
          {
            id: string;
            walletName: string;
            isLedgerEnabled: boolean;
            ableBalance: string;
            freezeBalance: string;
            settlingAbleBalance: string;
            settlingFreezeBalance: string;
          }[]
        >('/api/v1/finance/wallets')
      ).data,
  });

  const { data: invoices } = useQuery({
    queryKey: ['finance-invoices', profile?.companyId],
    enabled: Boolean(profile && tab === 'wallets' && hasPermission(AUTH_CODES.FINANCE_INVOICE_MANAGE)),
    queryFn: async () => (await apiRequest<InvoiceRow[]>('/api/v1/finance/invoices?pageSize=100')).data,
  });

  const { data: legalSubjects } = useQuery({
    queryKey: ['legal-subjects', profile?.companyId],
    enabled: Boolean(profile && walletOpen),
    queryFn: async () =>
      (await apiRequest<{ id: string; subjectName: string }[]>('/api/v1/legal-subjects')).data,
  });

  const { data: billItemsData } = useQuery({
    queryKey: ['finance-bill-items', profile?.companyId, quickFilter],
    enabled: Boolean(profile && tab === 'bills' && billViewMode === 'items'),
    queryFn: async () =>
      (
        await apiRequest<
          Array<{
            id: string;
            billId: string;
            billCode: string;
            billItemCode: string;
            subjectName: string;
            tradeDirection: string;
            counterpartyName: string;
            propertyAddressSnapshot: string | null;
            billTerm: string | null;
            itemTradeDate: string;
            amount: string;
            realAmount: string;
            billStatus: string;
            costBearingParty: string;
            remark: string | null;
          }>
        >('/api/v1/finance/bill-items?pageSize=100')
      ).data,
  });

  const { data: arrearsData } = useQuery({
    queryKey: ['finance-arrears', profile?.companyId, arrearsCounterparty],
    enabled: Boolean(profile && tab === 'arrears'),
    queryFn: async () =>
      (
        await apiRequest<{
          summary: {
            totalCount: number;
            arrearageMoney: string;
            realPayMoney: string;
            restTotalMoney: string;
            overdueBuckets: { d1_3: number; d4_7: number; d8_15: number; d15plus: number };
          };
          items: Array<BillRow & { counterpartyType: string }>;
        }>(`/api/v1/finance/arrears${arrearsCounterparty ? `?counterpartyType=${arrearsCounterparty}` : ''}`)
      ).data,
  });

  const { data: planData } = useQuery({
    queryKey: ['finance-plan', profile?.companyId, planHousingFilter],
    enabled: Boolean(profile && tab === 'plan'),
    queryFn: async () =>
      (
        await apiRequest<
          Array<{
            month: string;
            receivableTotal: string;
            payableTotal: string;
            settledReceivable: string;
            settledPayable: string;
            openReceivable: string;
            openPayable: string;
            netPlanned: string;
            billCount: number;
          }>
        >(`/api/v1/finance/plan${planHousingFilter ? `?hasHousing=${planHousingFilter}` : ''}`)
      ).data,
  });

  const refreshFinance = async () => {
    await queryClient.invalidateQueries({ queryKey: ['finance-bills'] });
    await queryClient.invalidateQueries({ queryKey: ['finance-bill-items'] });
    await queryClient.invalidateQueries({ queryKey: ['finance-arrears'] });
    await queryClient.invalidateQueries({ queryKey: ['finance-plan'] });
    await queryClient.invalidateQueries({ queryKey: ['finance-bill-detail'] });
    await queryClient.invalidateQueries({ queryKey: ['finance-flows'] });
    await queryClient.invalidateQueries({ queryKey: ['finance-payouts'] });
    await queryClient.invalidateQueries({ queryKey: ['finance-payout-summary'] });
    await queryClient.invalidateQueries({ queryKey: ['finance-invoices'] });
    await queryClient.invalidateQueries({ queryKey: ['audit-alerts'] });
  };

  const resetFilters = () => {
    setKeyword('');
    setStoreFilter('');
    setBusinessTypeFilter('');
    setSourceTypeFilter('');
    setSalesmanFilter('');
    setStartDate('');
    setEndDate('');
    setQuickFilter('ALL');
    setFlowDirectionFilter('');
    setFlowMethodFilter('');
    setFlowAuditFilter('');
    setPayoutStoreFilter('');
    setPayoutPayeeFilter('');
    setPayoutBankFilter('');
    setPage(1);
  };

  const handleBatchRemind = async () => {
    if (selectedBillIds.length === 0) return;
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ remindedCount: number }>('/api/v1/finance/bills/batch-remind', {
        method: 'POST',
        body: { billIds: selectedBillIds, channel: 'SMS' },
      });
      setSelectedBillIds([]);
      setStatusNotice(`已向 ${res.data.remindedCount} 笔未结账单发送短信/微信催收提醒并写入审计日志`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleBatchAdvanceFlows = async (targetStage: 'AUDIT' | 'REVIEW' | 'CASHIER') => {
    const selected = (flows || []).filter((f) => selectedFlowIds.includes(f.id) && !f.isReversed && f.natureCode !== 'REVERSAL');
    if (selected.length === 0) return;
    setErrorMsg(null);
    setStatusNotice(null);
    let advancedCount = 0;
    try {
      for (const f of selected) {
        const stagesToRun: Array<'AUDIT' | 'REVIEW' | 'CASHIER'> = [];
        if (f.auditStatus === 'PENDING') stagesToRun.push('AUDIT');
        if (targetStage !== 'AUDIT' && f.reviewStatus === 'PENDING') stagesToRun.push('REVIEW');
        if (targetStage === 'CASHIER' && f.cashierStatus === 'PENDING') stagesToRun.push('CASHIER');
        for (const st of stagesToRun) {
          await apiRequest(`/api/v1/finance/flows/${f.id}/audit-transition`, {
            method: 'POST',
            body: { stage: st, decision: 'APPROVED', version: f.version },
          });
          f.version += 1;
          advancedCount += 1;
        }
      }
      setSelectedFlowIds([]);
      setStatusNotice(`已完成批量财务${targetStage === 'AUDIT' ? '审核' : targetStage === 'REVIEW' ? '复核' : '出纳'}处理（共推进 ${advancedCount} 个节点）`);
      await refreshFinance();
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const switchTab = (next: FinanceTab) => {
    setTab(next);
    setPage(1);
    router.replace(`/finance?tab=${next}`);
  };

  const handleSettle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settleTarget) return;
    setModalError(null);
    setStatusNotice(null);
    try {
      await apiRequest(`/api/v1/finance/bills/${settleTarget.id}/settle`, {
        method: 'POST',
        withIdempotency: true,
        body: {
          paymentMethodCode: settleMethod,
          tradeAmount: normalizeMoneyInput(settleAmount || settleTarget.debtAmount),
          transactionAt: new Date().toISOString(),
          evidencePictureUrls: settleEvidenceUrl.trim() ? [settleEvidenceUrl.trim()] : [],
          version: settleTarget.version,
        },
      });
      setSettleTarget(null);
      setSettleEvidenceUrl('');
      setStatusNotice('已生成实收付资金流水并完成账单核销');
      await refreshFinance();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleEditBill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editBillTarget) return;
    setModalError(null);
    setStatusNotice(null);
    try {
      await apiRequest(`/api/v1/finance/bills/${editBillTarget.id}`, {
        method: 'PATCH',
        body: {
          receivableAmount: normalizeMoneyInput(editBillForm.receivableAmount),
          tradeDate: editBillForm.tradeDate,
          remark: editBillForm.remark || undefined,
          isBadDebt: editBillForm.isBadDebt,
          isFrozen: editBillForm.isFrozen,
          version: editBillTarget.version,
        },
      });
      setEditBillTarget(null);
      setStatusNotice('已更新账单金额/日期并同步向顶部高敏待办发出变更记录');
      await refreshFinance();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleDeleteBill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteBillTarget) return;
    setModalError(null);
    setStatusNotice(null);
    try {
      await apiRequest(`/api/v1/finance/bills/${deleteBillTarget.id}`, {
        method: 'DELETE',
        body: {
          reason: deleteBillReason,
          version: deleteBillTarget.version,
        },
      });
      setDeleteBillTarget(null);
      setStatusNotice('已作废/删除未平账账单并触发审计提醒');
      await refreshFinance();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleCreateWallet = async (e: React.FormEvent) => {
    e.preventDefault();
    const subjectId = walletForm.legalSubjectId || legalSubjects?.[0]?.id;
    if (!subjectId) {
      setModalError('缺少合同主体 (LegalSubject)，请先在合同主体设置中添加');
      return;
    }
    setModalError(null);
    try {
      await apiRequest('/api/v1/finance/wallets', {
        method: 'POST',
        body: {
          legalSubjectId: subjectId,
          walletName: walletForm.walletName,
          motherMerchantNo: walletForm.motherMerchantNo || null,
          sonMerchantNo: walletForm.sonMerchantNo || null,
          isLedgerEnabled: walletForm.isLedgerEnabled,
        },
      });
      setWalletOpen(false);
      setStatusNotice('已创建企业支付商户四维钱包');
      await queryClient.invalidateQueries({ queryKey: ['finance-wallets'] });
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleUpdateInvoiceStatus = async (invoiceId: string, invoiceStatus: 'ISSUED' | 'RED_OFFSET') => {
    setErrorMsg(null);
    setStatusNotice(null);
    try {
      await apiRequest(`/api/v1/finance/invoices/${invoiceId}`, {
        method: 'PATCH',
        body: {
          invoiceStatus,
          invoiceNo: invoiceStatus === 'ISSUED' ? `FP-${Date.now().toString().slice(-8)}` : undefined,
        },
      });
      setStatusNotice(invoiceStatus === 'ISSUED' ? '已确认开票并回填电子发票号码' : '已红冲作废该电子发票');
      await refreshFinance();
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleBatchSettle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedBillIds.length === 0) return;
    setModalError(null);
    setStatusNotice(null);
    try {
      const res = await apiRequest<{ settledCount: number }>('/api/v1/finance/bills/batch-settle', {
        method: 'POST',
        withIdempotency: true,
        body: {
          billIds: selectedBillIds,
          paymentMethodCode: batchSettleForm.paymentMethodCode,
          transactionAt: new Date(batchSettleForm.transactionAt).toISOString(),
        },
      });
      setBatchSettleOpen(false);
      setSelectedBillIds([]);
      setStatusNotice(`已完成批量核销生成流水，共结清 ${res.data.settledCount} 笔账单`);
      await refreshFinance();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleDownloadExcel = async (opts?: { flowViewMode?: 'summary' | 'items' }) => {
    setErrorMsg(null);
    const today = new Date().toISOString().slice(0, 10);
    try {
      if (tab === 'bills') {
        const qs = new URLSearchParams({ viewMode: billViewMode });
        if (quickFilter) qs.set('quickFilter', quickFilter);
        if (storeFilter) qs.set('storeId', storeFilter);
        if (keyword.trim()) qs.set('keyword', keyword.trim());
        const fname = await apiDownloadFile(
          `/api/v1/finance/bills/export?${qs.toString()}`,
          `账单${billViewMode === 'items' ? '明细' : '汇总'}报表_${today}.xlsx`,
        );
        setStatusNotice(`已导出与全房通对齐的 Excel 报表：${fname}`);
        return;
      }
      if (tab === 'flows' || tab === 'reversals') {
        const vm = opts?.flowViewMode || flowViewMode;
        const fname = await apiDownloadFile(
          `/api/v1/finance/flows/export?viewMode=${vm}${storeFilter ? `&storeId=${encodeURIComponent(storeFilter)}` : ''}`,
          `${tab === 'reversals' ? '冲红流水' : '流水账'}${vm === 'items' ? '明细' : '汇总'}列表_${today}.xlsx`,
        );
        setStatusNotice(`已导出实收付流水 Excel：${fname}`);
        return;
      }
      if (tab === 'arrears') {
        const qs = arrearsCounterparty ? `?counterpartyType=${encodeURIComponent(arrearsCounterparty)}` : '';
        const fname = await apiDownloadFile(`/api/v1/finance/arrears/export${qs}`, `欠款统计明细_${today}.xlsx`);
        setStatusNotice(`已导出欠款统计 Excel：${fname}`);
        return;
      }
      if (tab === 'plan') {
        const qs = planHousingFilter ? `?hasHousing=${encodeURIComponent(planHousingFilter)}` : '';
        const fname = await apiDownloadFile(`/api/v1/finance/plan/export${qs}`, `收支计划汇总_${today}.xlsx`);
        setStatusNotice(`已导出收支计划 Excel：${fname}`);
        return;
      }
      if (tab === 'payouts') {
        const qs = payoutStoreFilter ? `?storeId=${encodeURIComponent(payoutStoreFilter)}` : '';
        const fname = await apiDownloadFile(`/api/v1/finance/payouts/export${qs}`, `代付清分报表_${today}.xlsx`);
        setStatusNotice(`已导出代付报表 Excel：${fname}`);
      }
    } catch (err) {
      setErrorMsg((err as Error).message || '导出 Excel 失败');
    }
  };

  const handleImportExcelFile = async (file: File) => {
    if (!importModalKind) return;
    setModalError(null);
    setImportResult(null);
    setImportUploading(true);
    try {
      const dataBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('文件读取失败')));
        reader.onerror = () => reject(new Error('文件读取失败'));
        reader.readAsDataURL(file);
      });

      if (importModalKind === 'bills') {
        const res = await apiRequest<{
          totalRows: number;
          successCount: number;
          failedCount: number;
          errors: Array<{ rowNo: number; message: string }>;
        }>('/api/v1/finance/bills/import', {
          method: 'POST',
          body: { fileName: file.name, dataBase64 },
        });
        setImportResult({
          summary: `共解析 ${res.data.totalRows} 行：成功导入 ${res.data.successCount} 笔账单，失败 ${res.data.failedCount} 笔`,
          errors: res.data.errors,
        });
      } else if (importModalKind === 'flowRemarks') {
        const res = await apiRequest<{
          totalRows: number;
          updatedCount: number;
          notFoundSerials: string[];
        }>('/api/v1/finance/flows/import-remarks', {
          method: 'POST',
          body: { fileName: file.name, dataBase64 },
        });
        setImportResult({
          summary: `共解析 ${res.data.totalRows} 行：成功更新 ${res.data.updatedCount} 笔流水备注，未匹配流水号 ${res.data.notFoundSerials.length} 条`,
          notFound: res.data.notFoundSerials,
        });
      } else if (importModalKind === 'payouts') {
        const res = await apiRequest<{
          totalRows: number;
          successCount: number;
          failedCount: number;
          errors: Array<{ rowNo: number; message: string }>;
        }>('/api/v1/finance/payouts/import', {
          method: 'POST',
          body: { fileName: file.name, dataBase64 },
        });
        setImportResult({
          summary: `共解析 ${res.data.totalRows} 行：成功提交 ${res.data.successCount} 笔代付，失败 ${res.data.failedCount} 笔`,
          errors: res.data.errors,
        });
      }
      await refreshFinance();
    } catch (err) {
      setModalError((err as Error).message || '导入处理失败');
    } finally {
      setImportUploading(false);
    }
  };

  const handleCreateManualBill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    const subjId = billCreateForm.feeSubjectId || feeSubjects?.[0]?.id;
    if (!subjId) return;
    setModalError(null);
    try {
      await apiRequest('/api/v1/finance/bills', {
        method: 'POST',
        withIdempotency: true,
        body: {
          storeId: profile.workContext?.currentWorkStoreId ?? undefined,
          tradeDirection: billCreateForm.tradeDirection,
          sourceType: 'MANUAL_ENTRY',
          counterpartyType: billCreateForm.counterpartyType,
          counterpartyName: billCreateForm.counterpartyName.trim(),
          propertyAddressSnapshot: billCreateForm.propertyAddressSnapshot.trim() || null,
          billPeriodStart: billCreateForm.billPeriodStart || null,
          billPeriodEnd: billCreateForm.billPeriodEnd || null,
          tradeDate: billCreateForm.tradeDate,
          settleImmediately: billCreateForm.settleImmediately,
          paymentMethodCode: billCreateForm.paymentMethodCode,
          items: [
            {
              feeSubjectId: subjId,
              itemTradeDate: billCreateForm.tradeDate,
              amount: normalizeMoneyInput(billCreateForm.amount),
              costBearingParty:
                billCreateForm.counterpartyType === 'LANDLORD'
                  ? 'LANDLORD'
                  : billCreateForm.tradeDirection === 'RECEIVABLE'
                    ? 'TENANT'
                    : 'COMPANY',
              remark: billCreateForm.remark,
            },
          ],
        },
      });
      setCreateBillOpen(false);
      setStatusNotice(
        billCreateForm.settleImmediately
          ? '手工记账已入账并自动生成实收付流水'
          : '手工记账已入账并生成待平账账单',
      );
      await refreshFinance();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const advanceFlowStage = async (flow: FlowRow) => {
    setErrorMsg(null);
    const stage =
      flow.auditStatus === 'PENDING'
        ? 'AUDIT'
        : flow.reviewStatus === 'PENDING'
          ? 'REVIEW'
          : flow.cashierStatus === 'PENDING'
            ? 'CASHIER'
            : 'FINAL_AUDIT';
    try {
      await apiRequest(`/api/v1/finance/flows/${flow.id}/audit-transition`, {
        method: 'POST',
        body: { stage, decision: 'APPROVED', version: flow.version },
      });
      setStatusNotice(`流水 ${flow.serialNumber} 已推进审核阶段 (${stage})`);
      await refreshFinance();
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleReverseFlow = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reverseTarget) return;
    setModalError(null);
    try {
      await apiRequest(`/api/v1/finance/flows/${reverseTarget.id}/reverse`, {
        method: 'POST',
        withIdempotency: true,
        body: { reverseReason, version: reverseTarget.version },
      });
      setReverseTarget(null);
      setStatusNotice('已完成反平账红冲，并向顶部「高敏待办」派发强制已读提醒');
      await refreshFinance();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleSubmitPayout = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    try {
      const flowId = payoutForm.financeFlowId || flows?.[0]?.id;
      const flow = flows?.find((item) => item.id === flowId);
      const walletId = payoutForm.walletId || wallets?.[0]?.id;
      await apiRequest('/api/v1/finance/payouts', {
        method: 'POST',
        withIdempotency: true,
        body: {
          ...payoutForm,
          shouldAmount: normalizeMoneyInput(payoutForm.shouldAmount),
          platformFee: normalizeMoneyInput(payoutForm.platformFee),
          channelFee: normalizeMoneyInput(payoutForm.channelFee),
          financeFlowId: flowId,
          storeId: flow?.storeId,
          walletId,
          publicTag: 'PRIVATE_PERSON',
        },
      });
      setPayoutOpen(false);
      setStatusNotice('四段净额守恒代付出款单已入队');
      await refreshFinance();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleCreateInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    try {
      await apiRequest('/api/v1/finance/invoices', {
        method: 'POST',
        body: {
          ...invoiceForm,
          invoiceAmount: normalizeMoneyInput(invoiceForm.invoiceAmount),
        },
      });
      setInvoiceOpen(false);
      setStatusNotice('已提交电子发票开票申请');
      await refreshFinance();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const renderModalError = () => {
    if (!modalError) return null;
    const isPolicyLock = modalError.includes('财务风控') || modalError.includes('noUpdateMoney') || modalError.includes('directDeleteFinance');
    return (
      <div className="space-y-1.5 rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
        <div>{modalError}</div>
        {isPolicyLock && (
          <div>
            <Link
              href="/settings?tab=rules&domain=FINANCE_POLICY"
              className="font-medium text-[#245ce5] underline hover:text-[#185bb1]"
            >
              前往「系统设置 → 业态默认规则（财务强控）」调整开关 →
            </Link>
          </div>
        )}
      </div>
    );
  };

  const computedNet = (
    Number(payoutForm.shouldAmount || 0) -
    Number(payoutForm.platformFee || 0) -
    Number(payoutForm.channelFee || 0)
  ).toFixed(2);

  const settleableBills = useMemo(
    () => bills.filter((b) => Number(b.debtAmount) > 0 && b.billStatus !== 'CANCELLED'),
    [bills],
  );
  const pagedBills = useMemo(() => {
    const start = (page - 1) * pageSize;
    return bills.slice(start, start + pageSize);
  }, [bills, page, pageSize]);
  const pagedBillItems = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    const list = (billItemsData || []).filter((it) => {
      if (!kw) return true;
      return (
        it.billCode.toLowerCase().includes(kw) ||
        it.counterpartyName.toLowerCase().includes(kw) ||
        (it.propertyAddressSnapshot || '').toLowerCase().includes(kw) ||
        it.subjectName.toLowerCase().includes(kw)
      );
    });
    const start = (page - 1) * pageSize;
    return { items: list.slice(start, start + pageSize), total: list.length };
  }, [billItemsData, keyword, page, pageSize]);

  const allSettleableSelected =
    settleableBills.length > 0 && settleableBills.every((b) => selectedBillIds.includes(b.id));

  const billTotals = useMemo(() => {
    const recv = bills.reduce((s, b) => s + Number(b.receivableAmount || 0), 0);
    const real = bills.reduce((s, b) => s + Number(b.realAmount || 0), 0);
    const debt = bills.reduce((s, b) => s + Number(b.debtAmount || 0), 0);
    const overdueCnt = bills.filter((b) => b.isOverdue && b.billStatus !== 'SETTLED').length;
    return { recv, real, debt, overdueCnt };
  }, [bills]);

  const flowList = useMemo(() => flows ?? [], [flows]);
  const pagedFlows = useMemo(() => {
    const start = (page - 1) * pageSize;
    return flowList.slice(start, start + pageSize);
  }, [flowList, page, pageSize]);

  const flattenedFlowItems = useMemo(() => {
    const rows: Array<{
      key: string;
      flow: FlowRow;
      subjectName: string;
      level1Code: string;
      remark: string | null;
      allocatedAmount: string;
    }> = [];
    for (const f of flowList) {
      if (f.itemDetails && f.itemDetails.length > 0) {
        f.itemDetails.forEach((it, idx) => {
          rows.push({
            key: `${f.id}-${idx}`,
            flow: f,
            subjectName: it.subjectName,
            level1Code: it.level1Code,
            remark: it.remark,
            allocatedAmount: it.allocatedAmount,
          });
        });
      } else {
        rows.push({
          key: f.id,
          flow: f,
          subjectName: f.tradeDirection === 'PAYABLE' ? '应付核销' : '应收核销',
          level1Code: f.sourceType ? BILL_SOURCE_LABELS[f.sourceType] || f.sourceType : '日常流水',
          remark: f.remark || null,
          allocatedAmount: f.tradeAmount,
        });
      }
    }
    const start = (page - 1) * pageSize;
    return { items: rows.slice(start, start + pageSize), total: rows.length };
  }, [flowList, page, pageSize]);

  const flowTotals = useMemo(() => {
    let income = 0;
    let expense = 0;
    for (const f of flowList) {
      const amt = Number(f.tradeAmount || 0);
      if (f.tradeDirection === 'PAYABLE') expense += amt;
      else income += amt;
    }
    return { income, expense, net: income - expense };
  }, [flowList]);

  const filteredArrears = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return (arrearsData?.items || []).filter((b) => {
      if (arrearsSubTab === 'OTHER_TO_US' && b.tradeDirection !== 'RECEIVABLE') return false;
      if (arrearsSubTab === 'US_TO_OTHER' && b.tradeDirection !== 'PAYABLE') return false;
      if (arrearsSubTab === 'INTER_BRANCH' && b.counterpartyType !== 'OTHER') return false;
      if (arrearsStatusFilter === 'UNPAID' && b.isBadDebt) return false;
      if (arrearsStatusFilter === 'BAD_DEBT' && !b.isBadDebt) return false;
      if (kw) {
        const hit =
          b.billCode.toLowerCase().includes(kw) ||
          b.counterpartyName.toLowerCase().includes(kw) ||
          (b.propertyAddressSnapshot || '').toLowerCase().includes(kw);
        if (!hit) return false;
      }
      return true;
    });
  }, [arrearsData, arrearsSubTab, arrearsStatusFilter, keyword]);

  const pagedArrears = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredArrears.slice(start, start + pageSize);
  }, [filteredArrears, page, pageSize]);

  const filteredPayouts = useMemo(() => {
    return (payouts || []).filter((p) => {
      if (payoutPayeeFilter.trim() && !p.payeeName.toLowerCase().includes(payoutPayeeFilter.trim().toLowerCase())) return false;
      if (payoutBankFilter.trim() && !(p.bankName || '').toLowerCase().includes(payoutBankFilter.trim().toLowerCase())) return false;
      return true;
    });
  }, [payouts, payoutPayeeFilter, payoutBankFilter]);

  const pagedPayouts = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredPayouts.slice(start, start + pageSize);
  }, [filteredPayouts, page, pageSize]);

  const pagedInvoices = useMemo(() => {
    const list = invoices || [];
    const start = (page - 1) * pageSize;
    return list.slice(start, start + pageSize);
  }, [invoices, page, pageSize]);

  const visibleBillColumns = billColumns.filter((c) => c.visible);
  const isFlowModule = tab === 'bills' || tab === 'flows' || tab === 'reversals';

  return (
    <AppShell>
      <div className="space-y-3">
        <h1 className="sr-only">财务中心</h1>

        <div className="mw-saas-sheet">
          {/* QFT 1:1 Underline Module Tabs + Right Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5eaf2] bg-white px-4">
            <div className="flex items-center gap-6 overflow-x-auto">
              {isFlowModule &&
                [
                  { id: 'bills' as const, label: '账单' },
                  { id: 'flows' as const, label: '流水账' },
                  { id: 'reversals' as const, label: '冲红流水' },
                ].map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => switchTab(t.id)}
                    className={`relative whitespace-nowrap py-2.5 text-[13px] transition ${
                      tab === t.id
                        ? 'font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-[#245ce5]'
                        : 'text-[#526077] hover:text-[#191b2e]'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}

              {tab === 'arrears' &&
                [
                  { id: 'OTHER_TO_US' as const, label: '他人欠公司' },
                  { id: 'US_TO_OTHER' as const, label: '公司欠他人' },
                  { id: 'INTER_BRANCH' as const, label: '分公司之间借款' },
                ].map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setArrearsSubTab(t.id);
                      setPage(1);
                    }}
                    className={`relative whitespace-nowrap py-2.5 text-[13px] transition ${
                      arrearsSubTab === t.id
                        ? 'font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-[#245ce5]'
                        : 'text-[#526077] hover:text-[#191b2e]'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}

              {tab === 'plan' &&
                [
                  { id: 'true', label: '与房源有关收支计划' },
                  { id: 'false', label: '与房源无关收支计划' },
                  { id: '', label: '全部计划' },
                ].map((t) => (
                  <button
                    key={t.id || 'all'}
                    type="button"
                    onClick={() => {
                      setPlanHousingFilter(t.id);
                      setPage(1);
                    }}
                    className={`relative whitespace-nowrap py-2.5 text-[13px] transition ${
                      planHousingFilter === t.id
                        ? 'font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-[#245ce5]'
                        : 'text-[#526077] hover:text-[#191b2e]'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}

              {tab === 'payouts' &&
                [
                  { id: 'BILL_BATCH' as const, label: '账单批量代付' },
                  { id: 'FILE_BATCH' as const, label: '文件批量代付' },
                  { id: 'ENTRUST' as const, label: '轻托管代付' },
                ].map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setPayoutSubTab(t.id);
                      setPage(1);
                    }}
                    className={`relative whitespace-nowrap py-2.5 text-[13px] transition ${
                      payoutSubTab === t.id
                        ? 'font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-[#245ce5]'
                        : 'text-[#526077] hover:text-[#191b2e]'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}

              {tab === 'wallets' &&
                [
                  { id: 'invoices' as const, label: '开票管理' },
                  { id: 'wallets' as const, label: '企业商户钱包' },
                ].map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setWalletSubTab(t.id);
                      setPage(1);
                    }}
                    className={`relative whitespace-nowrap py-2.5 text-[13px] transition ${
                      walletSubTab === t.id
                        ? 'font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-[#245ce5]'
                        : 'text-[#526077] hover:text-[#191b2e]'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 py-1.5">
              {isFlowModule && (
                <div className="relative flex items-center">
                  <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#8b8fa3]" />
                  <input
                    value={keyword}
                    onChange={(e) => {
                      setKeyword(e.target.value);
                      setPage(1);
                    }}
                    placeholder="综合查询：物业地址/门牌号/房源编号/收付款人"
                    className="h-[32px] w-64 rounded-[6px] border border-[#dce4ec] bg-white pl-8 pr-2.5 text-[12px] focus:border-[#245ce5] focus:outline-none"
                  />
                </div>
              )}

              {tab === 'bills' && hasPermission(AUTH_CODES.FINANCE_BILL_CREATE) && (
                <button
                  type="button"
                  onClick={() => {
                    setModalError(null);
                    setImportResult(null);
                    setImportModalKind('bills');
                  }}
                  className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
                >
                  <Upload className="h-3.5 w-3.5 text-[#245ce5]" />
                  <span>批量导入</span>
                </button>
              )}

              {isFlowModule && hasPermission(AUTH_CODES.FINANCE_BILL_CREATE) && (
                <button
                  type="button"
                  onClick={() => {
                    setModalError(null);
                    setCreateBillOpen(true);
                  }}
                  className="mw-btn-primary inline-flex h-[32px] items-center gap-1 px-3 text-[12px] font-medium"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>记账</span>
                </button>
              )}

              {tab === 'arrears' && (
                <button
                  type="button"
                  onClick={() => void handleDownloadExcel()}
                  className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
                >
                  <Download className="h-3.5 w-3.5 text-[#245ce5]" />
                  <span>导出欠款</span>
                </button>
              )}

              {tab === 'plan' && (
                <>
                  {hasPermission(AUTH_CODES.FINANCE_BILL_CREATE) && (
                    <button
                      type="button"
                      onClick={() => {
                        setModalError(null);
                        setCreateBillOpen(true);
                      }}
                      className="mw-btn-primary inline-flex h-[32px] items-center gap-1 px-3 text-[12px] font-medium"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>添加计划</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleDownloadExcel()}
                    className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
                  >
                    <Download className="h-3.5 w-3.5 text-[#245ce5]" />
                    <span>导出计划</span>
                  </button>
                </>
              )}

              {tab === 'payouts' && hasPermission(AUTH_CODES.FINANCE_PAYOUT_MANAGE) && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setModalError(null);
                      setImportResult(null);
                      setImportModalKind('payouts');
                    }}
                    className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
                  >
                    <Upload className="h-3.5 w-3.5 text-[#245ce5]" />
                    <span>批量代付导入</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDownloadExcel()}
                    className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
                  >
                    <Download className="h-3.5 w-3.5 text-[#245ce5]" />
                    <span>导出报表</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setModalError(null);
                      setPayoutOpen(true);
                    }}
                    className="mw-btn-primary inline-flex h-[32px] items-center gap-1 px-3 text-[12px] font-medium"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>发起代付出款单</span>
                  </button>
                </>
              )}

              {tab === 'wallets' && (
                <>
                  {hasPermission(AUTH_CODES.FINANCE_PAYOUT_MANAGE) && (
                    <button
                      type="button"
                      onClick={() => {
                        setModalError(null);
                        setWalletOpen(true);
                      }}
                      className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>新增支付钱包</span>
                    </button>
                  )}
                  {hasPermission(AUTH_CODES.FINANCE_INVOICE_MANAGE) && (
                    <button
                      type="button"
                      onClick={() => {
                        setModalError(null);
                        setInvoiceOpen(true);
                      }}
                      className="mw-btn-primary inline-flex h-[32px] items-center gap-1 px-3 text-[12px] font-medium"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>申请开票</span>
                    </button>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Filter & Radio Strip for BILLS */}
          {tab === 'bills' && (
            <>
              <div className="space-y-2 border-b border-[#e5eaf2] bg-[#fafbfd] px-4 py-2 text-[12px]">
                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[#647189]">查看方式：</span>
                    <div className="inline-flex overflow-hidden rounded-[6px] border border-[#dce4ec] bg-white">
                      <button
                        type="button"
                        onClick={() => {
                          setBillViewMode('summary');
                          setPage(1);
                        }}
                        className={`px-2.5 py-1 ${billViewMode === 'summary' ? 'bg-[#245ce5] font-medium text-white' : 'text-[#526077]'}`}
                      >
                        汇总
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setBillViewMode('items');
                          setPage(1);
                        }}
                        className={`border-l border-[#dce4ec] px-2.5 py-1 ${billViewMode === 'items' ? 'bg-[#245ce5] font-medium text-white' : 'text-[#526077]'}`}
                      >
                        明细
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center gap-1">
                    <span className="text-[#647189]">店面：</span>
                    <MwSelect
                      aria-label="店面"
                      size="xs"
                      value={storeFilter}
                      onChange={(e) => {
                        setStoreFilter(e.target.value);
                        setPage(1);
                      }}
                      className="min-w-[116px]"
                    >
                      <option value="">请选择</option>
                      {(stores || []).map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.storeName}
                        </option>
                      ))}
                    </MwSelect>
                  </div>

                  <div className="flex items-center gap-1">
                    <span className="text-[#647189]">业务类型：</span>
                    <MwSelect
                      aria-label="业务类型"
                      size="xs"
                      value={businessTypeFilter}
                      onChange={(e) => {
                        setBusinessTypeFilter(e.target.value);
                        setPage(1);
                      }}
                      className="min-w-[96px]"
                    >
                      <option value="">请选择</option>
                      <option value="WHOLE">整租</option>
                      <option value="JOINT">合租</option>
                      <option value="CENTRALIZED">集中式</option>
                    </MwSelect>
                  </div>

                  <div className="flex items-center gap-1">
                    <span className="text-[#647189]">账单来源：</span>
                    <MwSelect
                      aria-label="账单来源"
                      size="xs"
                      value={sourceTypeFilter}
                      onChange={(e) => {
                        setSourceTypeFilter(e.target.value);
                        setPage(1);
                      }}
                      className="min-w-[104px]"
                    >
                      <option value="">请选择</option>
                      <option value="CONTRACT_CYCLE">合同周期</option>
                      <option value="DEPOSIT_EARNEST">定金</option>
                      <option value="CHECKOUT_SETTLEMENT">退房结算</option>
                      <option value="WORK_ORDER">工单维修</option>
                      <option value="UTILITY_METER">水电抄表</option>
                      <option value="MANUAL_ENTRY">手工记账</option>
                    </MwSelect>
                  </div>

                  <div className="flex items-center gap-1">
                    <span className="text-[#647189]">业务员：</span>
                    <MwSelect
                      aria-label="业务员"
                      size="xs"
                      value={salesmanFilter}
                      onChange={(e) => {
                        setSalesmanFilter(e.target.value);
                        setPage(1);
                      }}
                      className="min-w-[100px]"
                    >
                      <option value="">请选择</option>
                      {(orgMembers || []).map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.displayName}
                        </option>
                      ))}
                    </MwSelect>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[#647189]">应收付日：</span>
                    <input
                      type="date"
                      value={startDate}
                      onChange={(e) => setStartDate(e.target.value)}
                      className="h-[30px] rounded-[6px] border border-[#dce4ec] bg-white px-2 text-[12px]"
                    />
                    <span className="text-[#8b8fa3]">至</span>
                    <input
                      type="date"
                      value={endDate}
                      onChange={(e) => setEndDate(e.target.value)}
                      className="h-[30px] rounded-[6px] border border-[#dce4ec] bg-white px-2 text-[12px]"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setPage(1)}
                    className="mw-btn-primary inline-flex h-[30px] items-center gap-1 px-3 text-[12px] font-medium"
                  >
                    <Search className="h-3.5 w-3.5" />
                    <span>搜索</span>
                  </button>
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="mw-btn-secondary inline-flex h-[30px] items-center gap-1 px-2.5 text-[12px]"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>重置</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5eaf2] bg-white px-4 py-2 text-[12px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  {[
                    { key: 'ALL', label: '全部' },
                    { key: 'RECEIVABLE', label: '应收' },
                    { key: 'PAYABLE', label: '应付' },
                    { key: 'PENDING_RECV', label: '待收' },
                    { key: 'PENDING_PAY', label: '待付' },
                    { key: 'OVERDUE', label: '逾期' },
                    { key: 'PAID_RECV', label: '已收' },
                    { key: 'PAID_PAY', label: '已付' },
                    { key: 'UNSETTLED', label: '待平账' },
                  ].map((s) => (
                    <button
                      key={s.key}
                      type="button"
                      onClick={() => {
                        setQuickFilter(s.key as BillQuickFilter);
                        setPage(1);
                      }}
                      className={`whitespace-nowrap rounded-[6px] border px-2.5 py-1 transition ${
                        quickFilter === s.key
                          ? 'border-[#245ce5] bg-[#eef4ff] font-medium text-[#245ce5]'
                          : 'border-[#dce4ec] bg-white text-[#526077] hover:border-[#c7d3e3]'
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleDownloadExcel()}
                    className="mw-btn-secondary inline-flex h-[28px] items-center gap-1 px-2.5 text-[11.5px]"
                  >
                    <Download className="h-3.5 w-3.5 text-[#245ce5]" />
                    <span>{billViewMode === 'items' ? '导出明细' : '导出汇总'}</span>
                  </button>
                  {billViewMode === 'summary' && (
                    <button
                      type="button"
                      title="列设置"
                      onClick={() => setBillColModalOpen(true)}
                      className="inline-flex h-[28px] w-[28px] items-center justify-center rounded-[6px] border border-[#dce4ec] bg-white text-[#526077] hover:bg-[#f4f7fb] hover:text-[#245ce5]"
                    >
                      <Columns3 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </>
          )}

          {/* Filter Strip for FLOWS / REVERSALS */}
          {(tab === 'flows' || tab === 'reversals') && (
            <div className="space-y-2 border-b border-[#e5eaf2] bg-[#fafbfd] px-4 py-2 text-[12px]">
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="flex items-center gap-1.5">
                  <span className="text-[#647189]">查看方式：</span>
                  <div className="inline-flex overflow-hidden rounded-[6px] border border-[#dce4ec] bg-white">
                    <button
                      type="button"
                      onClick={() => {
                        setFlowViewMode('summary');
                        setPage(1);
                      }}
                      className={`px-2.5 py-1 ${flowViewMode === 'summary' ? 'bg-[#245ce5] font-medium text-white' : 'text-[#526077]'}`}
                    >
                      汇总
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setFlowViewMode('items');
                        setPage(1);
                      }}
                      className={`border-l border-[#dce4ec] px-2.5 py-1 ${flowViewMode === 'items' ? 'bg-[#245ce5] font-medium text-white' : 'text-[#526077]'}`}
                    >
                      明细
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-1">
                  <span className="text-[#647189]">性质：</span>
                  <MwSelect
                    aria-label="流水性质"
                    size="xs"
                    value={flowDirectionFilter}
                    onChange={(e) => {
                      setFlowDirectionFilter(e.target.value as '' | 'RECEIVABLE' | 'PAYABLE');
                      setPage(1);
                    }}
                    className="min-w-[84px]"
                  >
                    <option value="">全部</option>
                    <option value="RECEIVABLE">收入</option>
                    <option value="PAYABLE">支出</option>
                  </MwSelect>
                </div>

                <div className="flex items-center gap-1">
                  <span className="text-[#647189]">店面：</span>
                  <MwSelect
                    aria-label="流水店面"
                    size="xs"
                    value={storeFilter}
                    onChange={(e) => {
                      setStoreFilter(e.target.value);
                      setPage(1);
                    }}
                    className="min-w-[116px]"
                  >
                    <option value="">请选择</option>
                    {(stores || []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.storeName}
                      </option>
                    ))}
                  </MwSelect>
                </div>

                <div className="flex items-center gap-1">
                  <span className="text-[#647189]">交易方式：</span>
                  <MwSelect
                    aria-label="交易方式"
                    size="xs"
                    value={flowMethodFilter}
                    onChange={(e) => {
                      setFlowMethodFilter(e.target.value);
                      setPage(1);
                    }}
                    className="min-w-[112px]"
                  >
                    <option value="">请选择</option>
                    <option value="wechat_pay">微信线上支付</option>
                    <option value="alipay">支付宝</option>
                    <option value="bank_transfer">银行转账</option>
                    <option value="cash">现金收讫</option>
                  </MwSelect>
                </div>

                <div className="flex items-center gap-1">
                  <span className="text-[#647189]">审核状态：</span>
                  <MwSelect
                    aria-label="审核状态"
                    size="xs"
                    value={flowAuditFilter}
                    onChange={(e) => {
                      setFlowAuditFilter(e.target.value);
                      setPage(1);
                    }}
                    className="min-w-[96px]"
                  >
                    <option value="">请选择</option>
                    <option value="PENDING">待终审</option>
                    <option value="APPROVED">已终审</option>
                  </MwSelect>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[#647189]">入账日期：</span>
                  <input
                    type="date"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="h-[30px] rounded-[6px] border border-[#dce4ec] bg-white px-2 text-[12px]"
                  />
                  <span className="text-[#8b8fa3]">至</span>
                  <input
                    type="date"
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    className="h-[30px] rounded-[6px] border border-[#dce4ec] bg-white px-2 text-[12px]"
                  />
                  <button
                    type="button"
                    onClick={() => setPage(1)}
                    className="mw-btn-primary inline-flex h-[30px] items-center gap-1 px-3 text-[12px] font-medium"
                  >
                    <Search className="h-3.5 w-3.5" />
                    <span>搜索</span>
                  </button>
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="mw-btn-secondary inline-flex h-[30px] items-center gap-1 px-2.5 text-[12px]"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>重置</span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setModalError(null);
                      setImportResult(null);
                      setImportModalKind('flowRemarks');
                    }}
                    className="mw-btn-secondary inline-flex h-[28px] items-center gap-1 px-2.5 text-[11.5px]"
                  >
                    <Upload className="h-3.5 w-3.5 text-[#245ce5]" />
                    <span>导入备注</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDownloadExcel({ flowViewMode: 'summary' })}
                    className="mw-btn-secondary inline-flex h-[28px] items-center gap-1 px-2.5 text-[11.5px]"
                  >
                    <Download className="h-3.5 w-3.5 text-[#245ce5]" />
                    <span>导出汇总</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDownloadExcel({ flowViewMode: 'items' })}
                    className="mw-btn-secondary inline-flex h-[28px] items-center gap-1 px-2.5 text-[11.5px]"
                  >
                    <Download className="h-3.5 w-3.5 text-[#245ce5]" />
                    <span>导出明细</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-4 py-2 text-[12px] text-[#a43e42]">
              <span>{errorMsg}</span>
              {(errorMsg.includes('风控规则') || errorMsg.includes('改价') || errorMsg.includes('删除账单')) && (
                <Link href="/settings?tab=rules" className="font-semibold text-[#245ce5] hover:underline">
                  前往系统设置调整风控开关 →
                </Link>
              )}
            </div>
          )}
          {statusNotice && (
            <div className="mx-4 mt-3 flex items-center justify-between rounded-[10px] border border-[#bfe5d2] bg-[#edf8f2] px-4 py-2 text-[12px] text-[#216c54]">
              <span>{statusNotice}</span>
              <button type="button" onClick={() => setStatusNotice(null)} className="hover:underline">
                关闭
              </button>
            </div>
          )}

          {/* TAB 1: BILLS — 15-Column Summary & 12-Column Detail */}
          {tab === 'bills' && billViewMode === 'summary' && (
            <div className="flex flex-1 flex-col">
              <div className="mw-saas-sheet-body max-h-[calc(100vh-340px)] overflow-auto">
                <table className="mw-qft-table">
                  <thead>
                    <tr>
                      <th className="sticky left-0 z-30 w-9 bg-[#f8fafc] px-3">
                        <input
                          type="checkbox"
                          aria-label="全选待核销账单"
                          disabled={settleableBills.length === 0}
                          checked={allSettleableSelected}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedBillIds(settleableBills.map((b) => b.id));
                            } else {
                              setSelectedBillIds([]);
                            }
                          }}
                        />
                      </th>
                      {visibleBillColumns.map((col, idx) => (
                        <th
                          key={col.key}
                          className={
                            idx === 0 ? 'sticky left-9 z-30 bg-[#f8fafc] shadow-[2px_0_4px_-2px_rgba(15,23,42,0.08)]' : undefined
                          }
                        >
                          {col.label}
                        </th>
                      ))}
                      <th className="mw-qft-sticky-right">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedBills.length === 0 ? (
                      <tr>
                        <td colSpan={visibleBillColumns.length + 2} className="px-4 py-12 text-center text-[12.5px] text-[#8b8fa3]">
                          当前筛选条件下暂无账单记录
                        </td>
                      </tr>
                    ) : (
                      pagedBills.map((b) => {
                        const statusBadge = BILL_STATUS_BADGES[b.billStatus] || BILL_STATUS_BADGES.PENDING;
                        const hasDebt = Number(b.debtAmount) > 0;
                        const canSettle = hasDebt && b.billStatus !== 'CANCELLED';
                        const canModify =
                          b.billStatus !== 'SETTLED' &&
                          b.billStatus !== 'CANCELLED' &&
                          hasPermission(AUTH_CODES.FINANCE_BILL_CREATE);
                        const renderBillCell = (k: string) => {
                          switch (k) {
                            case 'houseCode':
                              return (
                                <button
                                  type="button"
                                  onClick={() => setBillDetailId(b.id)}
                                  className="font-mono font-semibold text-[#245ce5] hover:underline"
                                >
                                  {b.houseCode || b.billCode}
                                </button>
                              );
                            case 'storeName':
                              return <span className="text-[#4f5368]">{b.storeName || '—'}</span>;
                            case 'areaName':
                              return <span className="text-[#4f5368]">{b.areaName || '—'}</span>;
                            case 'businessType':
                              return <span className="text-[#4f5368]">{b.businessType ? BUSINESS_TYPE_LABELS[b.businessType] || b.businessType : '—'}</span>;
                            case 'propertyAddress':
                              return <span className="text-[#191b2e]">{b.propertyAddressSnapshot || '手工记账'}</span>;
                            case 'sourceType':
                              return <span className="text-[#4f5368]">{b.sourceType ? BILL_SOURCE_LABELS[b.sourceType] || b.sourceType : '手工记账'}</span>;
                            case 'counterpartyName':
                              return (
                                <span className="font-medium text-[#191b2e]">
                                  {b.counterpartyName}
                                  <span className="ml-1 text-[10.5px] text-[#8b8fa3]">
                                    ({b.tradeDirection === 'RECEIVABLE' ? '收' : '付'})
                                  </span>
                                </span>
                              );
                            case 'tradeDate':
                              return (
                                <span className="font-mono text-[#4f5368]">
                                  {b.tradeDate}
                                  {b.isOverdue && b.billStatus !== 'SETTLED' && (
                                    <span className="ml-1 text-[10.5px] font-medium text-[#a43e42]">(逾期{b.overdueDays}天)</span>
                                  )}
                                </span>
                              );
                            case 'billTerm':
                              return <span className="text-[#526077]">{b.billTerm || '1/1'}</span>;
                            case 'billPeriod':
                              return (
                                <span className="font-mono text-[#526077]">
                                  {b.billPeriodStart && b.billPeriodEnd ? `${b.billPeriodStart} ~ ${b.billPeriodEnd}` : '—'}
                                </span>
                              );
                            case 'lateFeeAmount':
                              return <span className="font-mono text-[#526077]">¥{b.lateFeeAmount}</span>;
                            case 'receivableAmount':
                              return (
                                <span className={`font-mono font-semibold ${b.tradeDirection === 'PAYABLE' ? 'text-[#9a5b10]' : 'text-[#191b2e]'}`}>
                                  {b.tradeDirection === 'PAYABLE' ? `-¥${b.receivableAmount}` : `¥${b.receivableAmount}`}
                                </span>
                              );
                            case 'realAmount':
                              return <span className="font-mono text-[#216c54]">¥{b.realAmount}</span>;
                            case 'billStatus':
                              return (
                                <div className="flex items-center gap-1">
                                  <span className={statusBadge.className}>{statusBadge.label}</span>
                                  {b.syncStatus && b.syncStatus !== 'SYNCED' && (
                                    <span className="text-[10.5px] text-[#8b8fa3]">{READ_SYNC_LABELS[b.syncStatus] || b.syncStatus}</span>
                                  )}
                                </div>
                              );
                            default:
                              return '—';
                          }
                        };
                        return (
                          <tr key={b.id} className="hover:bg-[#f8fbff]">
                            <td className="sticky left-0 z-10 bg-white px-3 py-2">
                              <input
                                type="checkbox"
                                disabled={!canSettle}
                                checked={selectedBillIds.includes(b.id)}
                                onChange={(e) => {
                                  setSelectedBillIds((prev) =>
                                    e.target.checked ? [...prev, b.id] : prev.filter((id) => id !== b.id),
                                  );
                                }}
                              />
                            </td>
                            {visibleBillColumns.map((col, idx) => (
                              <td
                                key={col.key}
                                className={`whitespace-nowrap px-3 py-2 ${
                                  idx === 0 ? 'sticky left-9 z-10 bg-white shadow-[2px_0_4px_-2px_rgba(15,23,42,0.08)]' : ''
                                }`}
                              >
                                {renderBillCell(col.key)}
                              </td>
                            ))}
                            <td className="mw-qft-sticky-right">
                              <div className="inline-flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setBillDetailTab('info');
                                    setBillDetailId(b.id);
                                  }}
                                  className="mw-qft-btn-view"
                                >
                                  查看
                                </button>
                                {canSettle && hasPermission(AUTH_CODES.FINANCE_BILL_SETTLE) && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setModalError(null);
                                      setSettleTarget(b);
                                      setSettleAmount(b.debtAmount);
                                    }}
                                    className="mw-qft-btn-view inline-flex items-center gap-0.5"
                                  >
                                    <CheckCircle2 className="h-3 w-3" />
                                    核销
                                  </button>
                                )}
                                {canModify && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      const rect = e.currentTarget.getBoundingClientRect();
                                      setBillActionMenu({
                                        bill: b,
                                        x: Math.min(rect.right - 132, window.innerWidth - 144),
                                        y: Math.min(rect.bottom + 6, window.innerHeight - 130),
                                      });
                                    }}
                                    className="mw-qft-btn-more"
                                  >
                                    更多
                                    <ChevronDown className="h-3 w-3" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {/* Collapsible Balance Summary */}
              <div className="border-t border-[#e5eaf2] bg-[#fafbfd] px-4 py-1.5 text-[11.5px] text-[#526077]">
                <button
                  type="button"
                  onClick={() => setSummaryExpanded((v) => !v)}
                  className="inline-flex items-center gap-1 font-medium text-[#245ce5] hover:underline"
                >
                  {summaryExpanded ? '收起收支余额统计' : '展开收支余额统计'}
                  {summaryExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </button>
                {summaryExpanded && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-5 font-mono text-[12px] tabular-nums">
                    <span>应收付合计：<strong className="text-[#191b2e]">¥{billTotals.recv.toFixed(2)}</strong></span>
                    <span className="text-[#216c54]">已实收付合计：<strong>¥{billTotals.real.toFixed(2)}</strong></span>
                    <span className="text-[#a43e42]">剩余未结合计：<strong>¥{billTotals.debt.toFixed(2)}</strong></span>
                    <span>逾期账单：<strong>{billTotals.overdueCnt}</strong> 笔</span>
                  </div>
                )}
              </div>

              <QftPagination
                page={page}
                pageSize={pageSize}
                total={bills.length}
                onPageChange={setPage}
                onPageSizeChange={(n) => {
                  setPageSize(n);
                  setPage(1);
                }}
                leftSummary={
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={selectedBillIds.length === 0}
                      onClick={() => void handleBatchRemind()}
                      className="mw-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] disabled:opacity-45"
                    >
                      <Send className="h-3 w-3 text-[#245ce5]" />
                      批量催收{selectedBillIds.length > 0 ? ` (${selectedBillIds.length})` : ''}
                    </button>
                    {hasPermission(AUTH_CODES.FINANCE_BILL_SETTLE) && (
                      <button
                        type="button"
                        disabled={selectedBillIds.length === 0}
                        onClick={() => {
                          setModalError(null);
                          setBatchSettleOpen(true);
                        }}
                        className="mw-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] disabled:opacity-45"
                      >
                        <Layers className="h-3 w-3 text-[#245ce5]" />
                        批量生成流水{selectedBillIds.length > 0 ? ` (${selectedBillIds.length})` : ''}
                      </button>
                    )}
                  </div>
                }
              />
            </div>
          )}

          {/* TAB 1B: BILL ITEMS FLATTENED MODE */}
          {tab === 'bills' && billViewMode === 'items' && (
            <div className="flex flex-1 flex-col">
              <div className="mw-saas-sheet-body max-h-[calc(100vh-340px)] overflow-auto">
                <table className="mw-qft-table">
                  <thead>
                    <tr>
                      <th>子项编号</th>
                      <th>账单号</th>
                      <th>费用科目</th>
                      <th>收付方向</th>
                      <th>物业地址</th>
                      <th>收付款人</th>
                      <th>应收付日</th>
                      <th>明细金额</th>
                      <th>已核销</th>
                      <th>承担方</th>
                      <th>状态</th>
                      <th>备注</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedBillItems.items.map((it) => {
                      const badge = BILL_STATUS_BADGES[it.billStatus] || BILL_STATUS_BADGES.PENDING;
                      return (
                        <tr key={it.id} className="hover:bg-[#f8fbff]">
                          <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-[#191b2e]">{it.billItemCode}</td>
                          <td className="whitespace-nowrap px-3 py-2">
                            <button type="button" onClick={() => setBillDetailId(it.billId)} className="font-mono text-[#245ce5] hover:underline">
                              {it.billCode}
                            </button>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 font-medium text-[#191b2e]">{it.subjectName}</td>
                          <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{it.tradeDirection === 'PAYABLE' ? '应付' : '应收'}</td>
                          <td className="whitespace-nowrap px-3 py-2 text-[#191b2e]">{it.propertyAddressSnapshot || '综合账目'}</td>
                          <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{it.counterpartyName}</td>
                          <td className="whitespace-nowrap px-3 py-2 font-mono text-[#4f5368]">{it.itemTradeDate}</td>
                          <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-[#191b2e]">¥{it.amount}</td>
                          <td className="whitespace-nowrap px-3 py-2 font-mono text-[#216c54]">¥{it.realAmount}</td>
                          <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{COST_BEARING_LABELS[it.costBearingParty] || it.costBearingParty}</td>
                          <td className="whitespace-nowrap px-3 py-2"><span className={badge.className}>{badge.label}</span></td>
                          <td className="whitespace-nowrap px-3 py-2 text-[#647189]">{it.remark || '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <QftPagination
                page={page}
                pageSize={pageSize}
                total={pagedBillItems.total}
                onPageChange={setPage}
                onPageSizeChange={(n) => {
                  setPageSize(n);
                  setPage(1);
                }}
              />
            </div>
          )}

          {/* TAB 2 & 2B: FLOWS & REVERSALS */}
          {(tab === 'flows' || tab === 'reversals') && flowViewMode === 'summary' && (
            <div className="flex flex-1 flex-col">
              <div className="mw-saas-sheet-body max-h-[calc(100vh-340px)] overflow-auto">
                <table className="mw-qft-table">
                  <thead>
                    <tr>
                      <th className="w-9 px-3">
                        <input
                          type="checkbox"
                          aria-label="全选当前页流水"
                          checked={pagedFlows.length > 0 && pagedFlows.every((f) => selectedFlowIds.includes(f.id))}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedFlowIds(pagedFlows.map((f) => f.id));
                            } else {
                              setSelectedFlowIds([]);
                            }
                          }}
                        />
                      </th>
                      <th>流水号</th>
                      <th>店面</th>
                      <th>商户名称</th>
                      <th>房源编号</th>
                      <th>流水来源</th>
                      <th>收付款人</th>
                      <th>交易金额</th>
                      <th>支付方式</th>
                      <th>物业地址</th>
                      <th>收付状态</th>
                      <th>交易时间</th>
                      <th>应收付时间</th>
                      <th>创建时间</th>
                      <th>初审 / 复核 / 出纳 / 终审</th>
                      <th className="mw-qft-sticky-right">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedFlows.length === 0 ? (
                      <tr>
                        <td colSpan={16} className="px-4 py-12 text-center text-[12.5px] text-[#8b8fa3]">
                          暂无匹配的{tab === 'reversals' ? '冲红' : ''}实收付流水记录
                        </td>
                      </tr>
                    ) : (
                      pagedFlows.map((f) => {
                        const auditB = FLOW_STAGE_BADGES[f.auditStatus] || FLOW_STAGE_BADGES.PENDING;
                        const reviewB = FLOW_STAGE_BADGES[f.reviewStatus] || FLOW_STAGE_BADGES.PENDING;
                        const cashierB = FLOW_STAGE_BADGES[f.cashierStatus] || FLOW_STAGE_BADGES.PENDING;
                        const finalB = FLOW_STAGE_BADGES[f.finalAuditStatus] || FLOW_STAGE_BADGES.PENDING;
                        return (
                          <tr key={f.id} className="hover:bg-[#f8fbff]">
                            <td className="px-3 py-2">
                              <input
                                type="checkbox"
                                aria-label={`选择流水 ${f.serialNumber}`}
                                checked={selectedFlowIds.includes(f.id)}
                                onChange={(e) => {
                                  setSelectedFlowIds((prev) =>
                                    e.target.checked ? [...prev, f.id] : prev.filter((id) => id !== f.id),
                                  );
                                }}
                              />
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-[#191b2e]">
                              <button
                                type="button"
                                onClick={() => {
                                  setFlowDetailTab('basic');
                                  setFlowDetail(f);
                                }}
                                className="font-mono font-semibold text-[#245ce5] hover:underline"
                              >
                                {f.serialNumber}
                              </button>
                              {f.isReversed && (
                                <span className="ml-1.5 text-[10.5px] font-medium text-[#a43e42]">已被冲正</span>
                              )}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{f.storeName || '—'}</td>
                            <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{f.walletName || '—'}</td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[#4f5368]">{f.houseCode || '—'}</td>
                            <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                              {f.sourceType ? BILL_SOURCE_LABELS[f.sourceType] || f.sourceType : f.natureCode === 'REVERSAL' ? '红冲调整' : '日常核销'}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-medium text-[#191b2e]">
                              {f.counterpartyName || f.linkedBills?.[0]?.counterpartyName || '—'}
                            </td>
                            <td
                              className={`whitespace-nowrap px-3 py-2 font-mono font-semibold tabular-nums ${
                                f.tradeDirection === 'PAYABLE' || Number(f.tradeAmount) < 0 ? 'text-[#a43e42]' : 'text-[#216c54]'
                              }`}
                            >
                              {f.tradeDirection === 'PAYABLE' && Number(f.tradeAmount) > 0 ? '-' : ''}¥{f.tradeAmount}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                              {PAYMENT_METHOD_LABELS[f.paymentMethodCode] || f.paymentMethodCode}
                            </td>
                            <td className="max-w-[180px] truncate px-3 py-2 text-[#191b2e]" title={f.propertyAddress || f.linkedBills?.[0]?.propertyAddressSnapshot || ''}>
                              {f.propertyAddress || f.linkedBills?.[0]?.propertyAddressSnapshot || '—'}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2">
                              <span
                                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                                  f.natureCode === 'REVERSAL'
                                    ? 'border-[#f3c9cb] bg-[#fff6f5] text-[#a43e42]'
                                    : f.tradeDirection === 'PAYABLE'
                                      ? 'border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]'
                                      : 'border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]'
                                }`}
                              >
                                {f.natureCode === 'REVERSAL'
                                  ? '红冲负向流水'
                                  : f.tradeDirection === 'PAYABLE'
                                    ? '支出流水'
                                    : '收入流水'}
                              </span>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[#4f5368]">
                              {String(f.transactionAt || '').slice(0, 16).replace('T', ' ')}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[#4f5368]">
                              {f.billTradeDate || '—'}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[#647189]">
                              {f.createdAt ? String(f.createdAt).slice(0, 16).replace('T', ' ') : '—'}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2">
                              <div className="flex items-center gap-1">
                                <span className={auditB.className}>初审:{auditB.label}</span>
                                <span className={reviewB.className}>复核:{reviewB.label}</span>
                                <span className={cashierB.className}>出纳:{cashierB.label}</span>
                                <span className={finalB.className}>终审:{finalB.label}</span>
                              </div>
                            </td>
                            <td className="mw-qft-sticky-right">
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setFlowDetailTab('basic');
                                    setFlowDetail(f);
                                  }}
                                  className="mw-qft-btn-view"
                                >
                                  查看
                                </button>
                                {f.finalAuditStatus === 'PENDING' && !f.isReversed && f.natureCode !== 'REVERSAL' && (
                                  <button
                                    type="button"
                                    onClick={() => void advanceFlowStage(f)}
                                    className="mw-qft-btn-more inline-flex items-center gap-0.5"
                                  >
                                    <Send className="h-3 w-3" />
                                    推进审级
                                  </button>
                                )}
                                {f.tradeDirection === 'PAYABLE' &&
                                  !f.isReversed &&
                                  f.natureCode !== 'REVERSAL' &&
                                  hasPermission(AUTH_CODES.FINANCE_PAYOUT_MANAGE) && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setModalError(null);
                                        setPayoutForm((prev) => ({
                                          ...prev,
                                          financeFlowId: f.id,
                                          shouldAmount: f.tradeAmount,
                                          payeeName: f.counterpartyName || f.linkedBills?.[0]?.counterpartyName || prev.payeeName,
                                        }));
                                        setPayoutOpen(true);
                                      }}
                                      className="mw-qft-btn-view inline-flex items-center gap-0.5"
                                    >
                                      <Banknote className="h-3 w-3 text-[#245ce5]" />
                                      代付
                                    </button>
                                  )}
                                {!f.isReversed && f.natureCode !== 'REVERSAL' && hasPermission(AUTH_CODES.FINANCE_FLOW_REVERSE) && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setModalError(null);
                                      setReverseTarget(f);
                                    }}
                                    className="inline-flex items-center gap-0.5 rounded-[4px] border border-[#f3c9cb] bg-[#fff6f5] px-2 py-0.5 text-[11.5px] font-medium text-[#a43e42] hover:bg-[#fee2e2]"
                                  >
                                    <RotateCcw className="h-3 w-3" />
                                    红冲
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {/* Collapsible Flow Balance Summary */}
              <div className="border-t border-[#e5eaf2] bg-[#fafbfd] px-4 py-1.5 text-[11.5px] text-[#526077]">
                <button
                  type="button"
                  onClick={() => setSummaryExpanded((v) => !v)}
                  className="inline-flex items-center gap-1 font-medium text-[#245ce5] hover:underline"
                >
                  {summaryExpanded ? '收起收支余额统计' : '展开收支余额统计'}
                  {summaryExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </button>
                {summaryExpanded && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-5 font-mono text-[12px] tabular-nums">
                    <span className="text-[#216c54]">收入流水合计：<strong>¥{flowTotals.income.toFixed(2)}</strong></span>
                    <span className="text-[#9a5b10]">支出流水合计：<strong>¥{flowTotals.expense.toFixed(2)}</strong></span>
                    <span className={flowTotals.net >= 0 ? 'text-[#245ce5]' : 'text-[#a43e42]'}>
                      净流入额：<strong>¥{flowTotals.net.toFixed(2)}</strong>
                    </span>
                    <span>总笔数：<strong>{flowList.length}</strong> 笔</span>
                  </div>
                )}
              </div>

              <QftPagination
                page={page}
                pageSize={pageSize}
                total={flowList.length}
                onPageChange={setPage}
                onPageSizeChange={(n) => {
                  setPageSize(n);
                  setPage(1);
                }}
                leftSummary={
                  tab === 'flows' ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={selectedFlowIds.length === 0}
                        onClick={() => void handleBatchAdvanceFlows('AUDIT')}
                        className="mw-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] disabled:opacity-45"
                      >
                        批量初审{selectedFlowIds.length > 0 ? ` (${selectedFlowIds.length})` : ''}
                      </button>
                      <button
                        type="button"
                        disabled={selectedFlowIds.length === 0}
                        onClick={() => void handleBatchAdvanceFlows('REVIEW')}
                        className="mw-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] disabled:opacity-45"
                      >
                        批量复核{selectedFlowIds.length > 0 ? ` (${selectedFlowIds.length})` : ''}
                      </button>
                      <button
                        type="button"
                        disabled={selectedFlowIds.length === 0}
                        onClick={() => void handleBatchAdvanceFlows('CASHIER')}
                        className="mw-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] disabled:opacity-45"
                      >
                        批量出纳{selectedFlowIds.length > 0 ? ` (${selectedFlowIds.length})` : ''}
                      </button>
                    </div>
                  ) : null
                }
              />
            </div>
          )}

          {(tab === 'flows' || tab === 'reversals') && flowViewMode === 'items' && (
            <div className="flex flex-1 flex-col">
              <div className="mw-saas-sheet-body max-h-[calc(100vh-340px)] overflow-auto">
                <table className="mw-qft-table">
                  <thead>
                    <tr>
                      <th>流水号</th>
                      <th>费用科目</th>
                      <th>科目分类</th>
                      <th>物业地址</th>
                      <th>收付款人</th>
                      <th>交易方式</th>
                      <th>分摊核销金额</th>
                      <th>交易时间</th>
                      <th>终审状态</th>
                      <th>备注</th>
                    </tr>
                  </thead>
                  <tbody>
                    {flattenedFlowItems.items.length === 0 ? (
                      <tr>
                        <td colSpan={10} className="px-4 py-12 text-center text-[12.5px] text-[#8b8fa3]">
                          暂无匹配的流水明细记录
                        </td>
                      </tr>
                    ) : (
                      flattenedFlowItems.items.map((it) => {
                        const finalB = FLOW_STAGE_BADGES[it.flow.finalAuditStatus] || FLOW_STAGE_BADGES.PENDING;
                        return (
                          <tr key={it.key} className="hover:bg-[#f8fbff]">
                            <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-[#191b2e]">{it.flow.serialNumber}</td>
                            <td className="whitespace-nowrap px-3 py-2 font-medium text-[#191b2e]">{it.subjectName}</td>
                            <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                              {FEE_LEVEL1_LABELS[it.level1Code] || BILL_SOURCE_LABELS[it.level1Code] || it.level1Code}
                            </td>
                            <td className="max-w-[180px] truncate px-3 py-2 text-[#191b2e]">
                              {it.flow.propertyAddress || it.flow.linkedBills?.[0]?.propertyAddressSnapshot || '—'}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                              {it.flow.counterpartyName || it.flow.linkedBills?.[0]?.counterpartyName || '—'}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                              {PAYMENT_METHOD_LABELS[it.flow.paymentMethodCode] || it.flow.paymentMethodCode}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-[#191b2e] tabular-nums">
                              ¥{it.allocatedAmount}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[#4f5368]">
                              {String(it.flow.transactionAt || '').slice(0, 16).replace('T', ' ')}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2">
                              <span className={finalB.className}>{finalB.label}</span>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-[#647189]">{it.remark || '—'}</td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
              <QftPagination
                page={page}
                pageSize={pageSize}
                total={flattenedFlowItems.total}
                onPageChange={setPage}
                onPageSizeChange={(n) => {
                  setPageSize(n);
                  setPage(1);
                }}
              />
            </div>
          )}

          {/* TAB 3B: ARREARS STATISTICS (No oversized KPI cards, QFT 13 cols) */}
          {tab === 'arrears' && (
            <div className="flex flex-1 flex-col">
              <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[#e5eaf2] bg-[#fafbfd] px-4 py-2 text-[12px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[#647189]">
                    共 <strong className="font-semibold text-[#191b2e]">{arrearsData?.summary.totalCount ?? 0}</strong> 笔未结 · 净欠款{' '}
                    <strong className="font-mono text-[#a43e42]">¥{arrearsData?.summary.restTotalMoney ?? '0.00'}</strong>
                  </span>
                  <span className="rounded-full border border-[#f3d9a8] bg-[#fef7ec] px-2 py-0.5 text-[11px] text-[#9a5b10]">
                    1-3天: {arrearsData?.summary.overdueBuckets.d1_3 ?? 0}
                  </span>
                  <span className="rounded-full border border-[#f3d9a8] bg-[#fef7ec] px-2 py-0.5 text-[11px] text-[#9a5b10]">
                    4-7天: {arrearsData?.summary.overdueBuckets.d4_7 ?? 0}
                  </span>
                  <span className="rounded-full border border-[#f3c9cb] bg-[#fff6f5] px-2 py-0.5 text-[11px] text-[#a43e42]">
                    8-15天: {arrearsData?.summary.overdueBuckets.d8_15 ?? 0}
                  </span>
                  <span className="rounded-full border border-[#f3c9cb] bg-[#fff6f5] px-2 py-0.5 text-[11px] text-[#a43e42]">
                    15天以上: {arrearsData?.summary.overdueBuckets.d15plus ?? 0}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    value={keyword}
                    onChange={(e) => {
                      setKeyword(e.target.value);
                      setPage(1);
                    }}
                    placeholder="账单号 / 物业地址 / 欠款人"
                    className="h-[28px] w-48 rounded-[6px] border border-[#dce4ec] bg-white px-2.5 text-[12px] focus:border-[#245ce5] focus:outline-none"
                  />
                  <MwSelect
                    aria-label="欠款人身份筛选"
                    size="xs"
                    value={arrearsCounterparty}
                    onChange={(e) => {
                      setArrearsCounterparty(e.target.value);
                      setPage(1);
                    }}
                    className="min-w-[120px]"
                  >
                    <option value="">全部欠款人身份</option>
                    <option value="TENANT">仅租客欠款</option>
                    <option value="LANDLORD">仅房东欠款</option>
                  </MwSelect>
                  <MwSelect
                    aria-label="欠款状态筛选"
                    size="xs"
                    value={arrearsStatusFilter}
                    onChange={(e) => {
                      setArrearsStatusFilter(e.target.value as 'ALL' | 'UNPAID' | 'BAD_DEBT');
                      setPage(1);
                    }}
                    className="min-w-[110px]"
                  >
                    <option value="ALL">全部欠款状态</option>
                    <option value="UNPAID">正常欠款</option>
                    <option value="BAD_DEBT">坏账标记</option>
                  </MwSelect>
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="mw-btn-secondary inline-flex h-[28px] items-center gap-1 px-2.5 text-[12px]"
                  >
                    <RotateCcw className="h-3 w-3" />
                    重置
                  </button>
                </div>
              </div>

              <div className="mw-saas-sheet-body max-h-[calc(100vh-340px)] overflow-auto">
                <table className="mw-qft-table">
                  <thead>
                    <tr>
                      <th>账单编号</th>
                      <th>店面</th>
                      <th>房源编号</th>
                      <th>物业地址</th>
                      <th>收付款人</th>
                      <th>收付身份</th>
                      <th>应收付日</th>
                      <th>逾期天数</th>
                      <th>应收付金额</th>
                      <th>已核销金额</th>
                      <th>欠款总额</th>
                      <th>坏账标记</th>
                      <th>收付状态</th>
                      <th className="mw-qft-sticky-right">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedArrears.length === 0 ? (
                      <tr>
                        <td colSpan={14} className="px-4 py-12 text-center text-[12.5px] text-[#8b8fa3]">
                          暂无匹配的欠款账单记录
                        </td>
                      </tr>
                    ) : (
                      pagedArrears.map((b) => {
                        const sb = BILL_STATUS_BADGES[b.billStatus] || BILL_STATUS_BADGES.PENDING;
                        return (
                          <tr key={b.id} className="hover:bg-[#f8fbff]">
                            <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-[#245ce5]">{b.billCode}</td>
                            <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{b.storeName || '—'}</td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[#4f5368]">{b.houseCode || '—'}</td>
                            <td className="max-w-[180px] truncate px-3 py-2 text-[#191b2e]" title={b.propertyAddressSnapshot || ''}>
                              {b.propertyAddressSnapshot || '综合账目'}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-medium text-[#191b2e]">{b.counterpartyName}</td>
                            <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                              {b.counterpartyType === 'TENANT' ? '租客' : b.counterpartyType === 'LANDLORD' ? '房东' : '其他'}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[#4f5368]">{b.tradeDate}</td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono tabular-nums">
                              {b.isOverdue ? (
                                <span className="font-semibold text-[#a43e42]">逾期 {b.overdueDays} 天</span>
                              ) : (
                                <span className="text-[#8b8fa3]">未逾期</span>
                              )}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[#191b2e] tabular-nums">¥{b.receivableAmount}</td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[#216c54] tabular-nums">¥{b.realAmount}</td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-[#a43e42] tabular-nums">¥{b.debtAmount}</td>
                            <td className="whitespace-nowrap px-3 py-2">
                              {b.isBadDebt ? (
                                <span className="rounded-full border border-[#f3c9cb] bg-[#fff6f5] px-2 py-0.5 text-[11px] text-[#a43e42]">坏账</span>
                              ) : (
                                <span className="text-[#8b8fa3]">正常</span>
                              )}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2">
                              <span className={sb.className}>{sb.label}</span>
                            </td>
                            <td className="mw-qft-sticky-right">
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setBillDetailTab('info');
                                    setBillDetailId(b.id);
                                  }}
                                  className="mw-qft-btn-view"
                                >
                                  查看
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setModalError(null);
                                    setSettleTarget(b);
                                    setSettleAmount(b.debtAmount);
                                  }}
                                  className="mw-qft-btn-more"
                                >
                                  立即补缴平账
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              <QftPagination
                page={page}
                pageSize={pageSize}
                total={filteredArrears.length}
                onPageChange={setPage}
                onPageSizeChange={(n) => {
                  setPageSize(n);
                  setPage(1);
                }}
              />
            </div>
          )}

          {/* TAB 3C: INCOME & EXPENDITURE MONTHLY PLAN */}
          {tab === 'plan' && (
            <div className="flex flex-1 flex-col">
              <div className="mw-saas-sheet-body max-h-[calc(100vh-300px)] overflow-auto">
                <table className="mw-qft-table">
                  <thead>
                    <tr>
                      <th>账期月份</th>
                      <th>关联账单数</th>
                      <th>计划应收总额</th>
                      <th>已收金额</th>
                      <th>未收金额</th>
                      <th>计划应付总额</th>
                      <th>已付金额</th>
                      <th>未付金额</th>
                      <th>当期净现金流预算</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(planData || []).length === 0 ? (
                      <tr>
                        <td colSpan={9} className="px-4 py-12 text-center text-[12.5px] text-[#8b8fa3]">
                          暂无收支计划数据
                        </td>
                      </tr>
                    ) : (
                      (planData || []).slice((page - 1) * pageSize, page * pageSize).map((m) => (
                        <tr key={m.month} className="hover:bg-[#f8fbff]">
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono font-semibold text-[#191b2e]">{m.month}</td>
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[#647189] tabular-nums">{m.billCount} 笔</td>
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[#216c54] tabular-nums">¥{m.receivableTotal}</td>
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[#4f5368] tabular-nums">¥{m.settledReceivable}</td>
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[#a43e42] tabular-nums">¥{m.openReceivable}</td>
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[#9a5b10] tabular-nums">¥{m.payableTotal}</td>
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[#4f5368] tabular-nums">¥{m.settledPayable}</td>
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[#9a5b10] tabular-nums">¥{m.openPayable}</td>
                          <td
                            className={`whitespace-nowrap px-4 py-2.5 font-mono font-semibold tabular-nums ${
                              Number(m.netPlanned) >= 0 ? 'text-[#245ce5]' : 'text-[#a43e42]'
                            }`}
                          >
                            ¥{m.netPlanned}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
              <QftPagination
                page={page}
                pageSize={pageSize}
                total={(planData || []).length}
                onPageChange={setPage}
                onPageSizeChange={(n) => {
                  setPageSize(n);
                  setPage(1);
                }}
              />
            </div>
          )}

          {/* TAB 3: PAYOUTS (No oversized KPI cards, QFT 14 cols) */}
          {tab === 'payouts' && (
            <div className="flex flex-1 flex-col">
              <div className="flex flex-wrap items-center gap-2.5 border-b border-[#e5eaf2] bg-[#fafbfd] px-4 py-2 text-[12px]">
                <span className="rounded bg-[#eef4ff] px-2 py-0.5 text-[11px] font-medium text-[#245ce5]">
                  {payoutSubTab === 'BILL_BATCH' ? '账单批量代付' : payoutSubTab === 'FILE_BATCH' ? '导入文件批次' : '委托付款授权'}
                </span>
                <div className="flex items-center gap-1">
                  <span className="text-[#647189]">店面：</span>
                  <MwSelect
                    aria-label="代付店面筛选"
                    size="xs"
                    value={payoutStoreFilter}
                    onChange={(e) => {
                      setPayoutStoreFilter(e.target.value);
                      setPage(1);
                    }}
                    className="min-w-[116px]"
                  >
                    <option value="">全部店面</option>
                    {(stores || []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.storeName}
                      </option>
                    ))}
                  </MwSelect>
                </div>
                <input
                  value={payoutPayeeFilter}
                  onChange={(e) => {
                    setPayoutPayeeFilter(e.target.value);
                    setPage(1);
                  }}
                  placeholder="收款人姓名"
                  className="h-[28px] w-36 rounded-[6px] border border-[#dce4ec] bg-white px-2.5 text-[12px] focus:border-[#245ce5] focus:outline-none"
                />
                <input
                  value={payoutBankFilter}
                  onChange={(e) => {
                    setPayoutBankFilter(e.target.value);
                    setPage(1);
                  }}
                  placeholder="收款银行名称"
                  className="h-[28px] w-36 rounded-[6px] border border-[#dce4ec] bg-white px-2.5 text-[12px] focus:border-[#245ce5] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={resetFilters}
                  className="mw-btn-secondary inline-flex h-[28px] items-center gap-1 px-2.5 text-[12px]"
                >
                  <RotateCcw className="h-3 w-3" />
                  重置
                </button>
              </div>

              <div className="mw-saas-sheet-body max-h-[calc(100vh-340px)] overflow-auto">
                <table className="mw-qft-table">
                  <thead>
                    <tr>
                      <th>代付单号</th>
                      <th>批次号</th>
                      <th>店面</th>
                      <th>收款人</th>
                      <th>公私标识</th>
                      <th>收款银行</th>
                      <th>银行账号</th>
                      <th>商户号</th>
                      <th>应代付金额</th>
                      <th>平台服务费</th>
                      <th>通道手续费</th>
                      <th>实际到账净额</th>
                      <th>出款状态</th>
                      <th>出款/创建时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedPayouts.length === 0 ? (
                      <tr>
                        <td colSpan={14} className="px-4 py-12 text-center text-[12.5px] text-[#8b8fa3]">
                          暂无匹配的代付流水记录
                        </td>
                      </tr>
                    ) : (
                      pagedPayouts.map((p) => {
                        const pb = PAYOUT_STATUS_BADGES[p.orderStatus] || PAYOUT_STATUS_BADGES.QUEUED;
                        return (
                          <tr key={p.id} className="hover:bg-[#f8fbff]">
                            <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-[#191b2e]">{p.orderNo}</td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[#647189]">{p.batchNo || '—'}</td>
                            <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{p.storeName || '—'}</td>
                            <td className="whitespace-nowrap px-3 py-2 font-medium text-[#191b2e]">{p.payeeName}</td>
                            <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                              {p.publicTag === 'CORPORATE_PUBLIC' ? '对公' : p.publicTag === 'PRIVATE_PERSON' ? '对私' : p.publicTag || '对私'}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{p.bankName || '—'}</td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[#647189]">{p.bankAccountMasked}</td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[#647189]">{p.merchantNo || '—'}</td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[#191b2e] tabular-nums">¥{p.shouldAmount}</td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[#9a5b10] tabular-nums">-¥{p.platformFee}</td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[#9a5b10] tabular-nums">-¥{p.channelFee}</td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-[#216c54] tabular-nums">¥{p.finalNetAmount}</td>
                            <td className="whitespace-nowrap px-3 py-2">
                              <span className={pb.className}>{pb.label}</span>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[#647189]">
                              {(p.actualPaidAt || p.createdAt || '').slice(0, 16).replace('T', ' ') || '—'}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              <QftPagination
                page={page}
                pageSize={pageSize}
                total={filteredPayouts.length}
                onPageChange={setPage}
                onPageSizeChange={(n) => {
                  setPageSize(n);
                  setPage(1);
                }}
                leftSummary={
                  payoutSummary ? (
                    <div className="flex flex-wrap items-center gap-4 font-mono text-[11.5px] text-[#526077] tabular-nums">
                      <span>应代付：<strong className="text-[#191b2e]">¥{payoutSummary.totalShouldAmount}</strong></span>
                      <span>平台费：<strong className="text-[#9a5b10]">-¥{payoutSummary.totalPlatformFee}</strong></span>
                      <span>通道费：<strong className="text-[#9a5b10]">-¥{payoutSummary.totalChannelFee}</strong></span>
                      <span>实到净额：<strong className="text-[#216c54]">¥{payoutSummary.totalFinalNetAmount}</strong></span>
                    </div>
                  ) : null
                }
              />
            </div>
          )}

          {/* TAB 4: INVOICE MANAGEMENT & MERCHANT WALLETS */}
          {tab === 'wallets' && walletSubTab === 'invoices' && (
            <div className="flex flex-1 flex-col">
              <div className="mw-saas-sheet-body max-h-[calc(100vh-300px)] overflow-auto">
                <table className="mw-qft-table">
                  <thead>
                    <tr>
                      <th>发票号码</th>
                      <th>发票类型</th>
                      <th>购买方抬头</th>
                      <th>购买方税号</th>
                      <th>业务类型</th>
                      <th>开票金额</th>
                      <th>开票状态</th>
                      <th>申请时间</th>
                      <th>开票时间</th>
                      <th className="mw-qft-sticky-right">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedInvoices.length === 0 ? (
                      <tr>
                        <td colSpan={10} className="px-4 py-12 text-center text-[12.5px] text-[#8b8fa3]">
                          暂无开票记录，可点击右上角「申请开票」发起电子发票申请
                        </td>
                      </tr>
                    ) : (
                      pagedInvoices.map((inv) => (
                        <tr key={inv.id} className="hover:bg-[#f8fbff]">
                          <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-[#245ce5]">
                            {inv.invoiceNo || '待赋码'}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{inv.invoiceType || '电子普通发票'}</td>
                          <td className="whitespace-nowrap px-3 py-2 font-medium text-[#191b2e]">{inv.buyerTitle}</td>
                          <td className="whitespace-nowrap px-3 py-2 font-mono text-[#647189]">{inv.buyerTaxNo}</td>
                          <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                            {inv.businessType ? BUSINESS_TYPE_LABELS[inv.businessType] || inv.businessType : '长租业务'}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-[#191b2e] tabular-nums">
                            ¥{inv.invoiceAmount}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                            {INVOICE_STATUS_LABELS[inv.invoiceStatus] || inv.invoiceStatus}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 font-mono text-[#647189]">
                            {inv.createdAt ? String(inv.createdAt).slice(0, 16).replace('T', ' ') : '—'}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 font-mono text-[#647189]">
                            {inv.issuedAt ? String(inv.issuedAt).slice(0, 16).replace('T', ' ') : '—'}
                          </td>
                          <td className="mw-qft-sticky-right">
                            <div className="flex items-center justify-end gap-1.5">
                              {(inv.invoiceStatus === 'APPLIED' || inv.invoiceStatus === 'ISSUING') && (
                                <button
                                  type="button"
                                  onClick={() => void handleUpdateInvoiceStatus(inv.id, 'ISSUED')}
                                  className="mw-qft-btn-more"
                                >
                                  确认已开票
                                </button>
                              )}
                              {inv.invoiceStatus !== 'RED_OFFSET' && inv.invoiceStatus !== 'CANCELLED' && (
                                <button
                                  type="button"
                                  onClick={() => void handleUpdateInvoiceStatus(inv.id, 'RED_OFFSET')}
                                  className="rounded-[4px] border border-[#f3c9cb] bg-[#fff6f5] px-2 py-0.5 text-[11.5px] font-medium text-[#a43e42] hover:bg-[#fee2e2]"
                                >
                                  红冲作废
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
              <QftPagination
                page={page}
                pageSize={pageSize}
                total={(invoices || []).length}
                onPageChange={setPage}
                onPageSizeChange={(n) => {
                  setPageSize(n);
                  setPage(1);
                }}
              />
            </div>
          )}

          {tab === 'wallets' && walletSubTab === 'wallets' && (
            <div className="flex-1 overflow-auto bg-[#f9fbfd] p-4">
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {(wallets || []).map((w) => (
                  <div key={w.id} className="mw-card space-y-2.5 p-4 text-[12px]">
                    <div className="flex items-center justify-between font-semibold text-[#191b2e]">
                      <span className="text-[14px]">{w.walletName}</span>
                      <span className="rounded-full border border-[#bfe5d2] bg-[#edf8f2] px-2.5 py-0.5 text-[11px] text-[#216c54]">
                        {w.isLedgerEnabled ? '已开通多方分账' : '标准直收商户'}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5 font-mono tabular-nums text-[#4f5368]">
                      <div className="rounded-[8px] bg-[#f8fbff] px-3 py-2">可用余额：<strong className="text-[#191b2e]">¥{w.ableBalance}</strong></div>
                      <div className="rounded-[8px] bg-[#f8fbff] px-3 py-2">冻结余额：<strong className="text-[#191b2e]">¥{w.freezeBalance}</strong></div>
                      <div className="rounded-[8px] bg-[#f8fbff] px-3 py-2">在途可用：<strong className="text-[#245ce5]">¥{w.settlingAbleBalance}</strong></div>
                      <div className="rounded-[8px] bg-[#f8fbff] px-3 py-2">在途冻结：<strong className="text-[#9a5b10]">¥{w.settlingFreezeBalance}</strong></div>
                    </div>
                  </div>
                ))}
                {(!wallets || wallets.length === 0) && (
                  <div className="col-span-full rounded-[12px] border border-dashed border-[#dce4ec] bg-white p-8 text-center text-[12.5px] text-[#8b8fa3]">
                    暂无企业支付商户钱包记录
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Custom Bill Columns Modal */}
        {billColModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0f172a]/40 p-4">
            <div className="w-full max-w-md rounded-[12px] border border-[#dce4ec] bg-white p-5 shadow-xl">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-[15px] font-semibold text-[#191b2e]">自定义账单展示列</h3>
                <button
                  type="button"
                  aria-label="关闭自定义列弹窗"
                  onClick={() => setBillColModalOpen(false)}
                  className="rounded p-1 text-[#647189] hover:bg-[#f3f6fa]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2 py-2 text-[12.5px]">
                {billColumns.map((col) => (
                  <label
                    key={col.key}
                    className="flex cursor-pointer items-center gap-2 rounded-[6px] border border-[#e5eaf2] px-2.5 py-1.5 hover:bg-[#f8fbff]"
                  >
                    <input
                      type="checkbox"
                      checked={col.visible}
                      onChange={(e) => {
                        setBillColumns((prev) =>
                          prev.map((c) => (c.key === col.key ? { ...c, visible: e.target.checked } : c)),
                        );
                      }}
                    />
                    <span className="text-[#191b2e]">{col.label}</span>
                  </label>
                ))}
              </div>
              <div className="mt-4 flex items-center justify-between border-t border-[#e5eaf2] pt-3">
                <button
                  type="button"
                  onClick={() => setBillColumns(DEFAULT_BILL_COLUMNS)}
                  className="text-[12px] text-[#245ce5] hover:underline"
                >
                  恢复默认全部显示
                </button>
                <button
                  type="button"
                  onClick={() => setBillColModalOpen(false)}
                  className="mw-btn-primary px-4 py-1.5 text-[12px]"
                >
                  确定
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Fixed Bill More Actions Popover */}
        {billActionMenu && (
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ left: billActionMenu.x, top: billActionMenu.y }}
            className="mw-popover fixed z-50 w-32 p-1.5 text-[12px]"
          >
            <button
              type="button"
              onClick={() => {
                const b = billActionMenu.bill;
                setBillActionMenu(null);
                setModalError(null);
                setEditBillForm({
                  receivableAmount: b.receivableAmount,
                  tradeDate: b.tradeDate,
                  remark: b.remark || '',
                  isBadDebt: Boolean(b.isBadDebt),
                  isFrozen: Boolean(b.isFrozen),
                });
                setEditBillTarget(b);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
            >
              <Edit3 className="h-3.5 w-3.5 text-[#526077]" />
              改价调整
            </button>
            <div className="my-1 border-t border-[#e8eef5]" />
            <button
              type="button"
              onClick={() => {
                const b = billActionMenu.bill;
                setBillActionMenu(null);
                setModalError(null);
                setDeleteBillReason('录入重复/费用科目有误');
                setDeleteBillTarget(b);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#a43e42] hover:bg-[#fff6f5]"
            >
              <Trash2 className="h-3.5 w-3.5" />
              作废账单
            </button>
          </div>
        )}

        {/* Centered QFT 3-Tab Bill Detail Modal */}
        <QftDetailModal
          open={Boolean(billDetail)}
          title={`账单详情 · ${billDetail?.billCode || ''}`}
          subtitle={billDetail?.propertyAddressSnapshot || '综合手工账单'}
          badges={
            billDetail
              ? (() => {
                  const sb = BILL_STATUS_BADGES[billDetail.billStatus] || BILL_STATUS_BADGES.PENDING;
                  return [
                    { label: billDetail.tradeDirection === 'PAYABLE' ? '应付账单' : '应收账单', className: 'rounded-full border border-[#bfd6ff] bg-[#e4eeff] px-2.5 py-0.5 text-[11px] font-medium text-[#185bb1]' },
                    { label: sb.label, className: sb.className },
                    ...(billDetail.isFrozen ? [{ label: '已冻结', className: 'rounded-full border border-[#cbd5e1] bg-[#f1f5f9] px-2 py-0.5 text-[11px] text-[#475569]' }] : []),
                  ];
                })()
              : []
          }
          headerActions={
            billDetail && (
              <>
                {Number(billDetail.debtAmount) > 0 &&
                  billDetail.billStatus !== 'CANCELLED' &&
                  hasPermission(AUTH_CODES.FINANCE_BILL_SETTLE) && (
                    <button
                      type="button"
                      onClick={() => {
                        setModalError(null);
                        setSettleTarget(billDetail);
                        setSettleAmount(billDetail.debtAmount);
                      }}
                      className="mw-btn-primary px-3 py-1.5 text-[12px] font-medium"
                    >
                      核销平账
                    </button>
                  )}
                {billDetail.billStatus !== 'SETTLED' &&
                  billDetail.billStatus !== 'CANCELLED' &&
                  hasPermission(AUTH_CODES.FINANCE_BILL_CREATE) && (
                    <button
                      type="button"
                      onClick={() => {
                        setModalError(null);
                        setEditBillForm({
                          receivableAmount: billDetail.receivableAmount,
                          tradeDate: billDetail.tradeDate,
                          remark: billDetail.remark || '',
                          isBadDebt: Boolean(billDetail.isBadDebt),
                          isFrozen: Boolean(billDetail.isFrozen),
                        });
                        setEditBillTarget(billDetail);
                      }}
                      className="mw-btn-secondary px-3 py-1.5 text-[12px]"
                    >
                      编辑账单
                    </button>
                  )}
                {billDetail.billStatus !== 'SETTLED' &&
                  billDetail.billStatus !== 'CANCELLED' &&
                  hasPermission(AUTH_CODES.FINANCE_BILL_CREATE) && (
                    <button
                      type="button"
                      onClick={() => {
                        setModalError(null);
                        setDeleteBillReason('录入重复/费用科目有误');
                        setDeleteBillTarget(billDetail);
                      }}
                      className="rounded-[8px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-1.5 text-[12px] text-[#a43e42]"
                    >
                      作废删除
                    </button>
                  )}
              </>
            )
          }
          tabs={[
            { key: 'info', label: '基本信息' },
            { key: 'items', label: '费用明细', count: billDetail?.items.length ?? 0 },
            { key: 'flows', label: '关联流水', count: billDetail?.flows?.length ?? 0 },
          ]}
          activeTab={billDetailTab}
          onTabChange={(k) => setBillDetailTab(k as typeof billDetailTab)}
          rightRail={
            billDetail && (
              <div className="space-y-3 text-[12px]">
                <div className="rounded-lg border border-[#e2e8f0] bg-white p-3">
                  <div className="mb-2 font-semibold text-[#191b2e]">账单金额概览</div>
                  <div className="space-y-1.5 text-[#475569]">
                    <div className="flex justify-between">
                      <span>应收付总额</span>
                      <span className="font-mono font-semibold text-[#191b2e]">¥{billDetail.receivableAmount}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>已核销实收付</span>
                      <span className="font-mono font-semibold text-[#216c54]">¥{billDetail.realAmount}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>待核销欠款</span>
                      <span className="font-mono font-semibold text-[#a43e42]">¥{billDetail.debtAmount}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>滞纳金</span>
                      <span className="font-mono text-[#9a5b10]">¥{billDetail.lateFeeAmount}</span>
                    </div>
                  </div>
                </div>
                <div className="rounded-lg border border-[#e2e8f0] bg-white p-3 text-[#475569] space-y-1.5">
                  <div className="flex justify-between">
                    <span>应收付日</span>
                    <span className="font-mono text-[#191b2e]">{billDetail.tradeDate}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>归属门店</span>
                    <span className="text-[#191b2e]">{billDetail.store?.storeName || billDetail.storeName || '—'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>房源编号</span>
                    <span className="font-mono text-[#191b2e]">{billDetail.housing?.houseCode || billDetail.houseCode || '—'}</span>
                  </div>
                </div>
              </div>
            )
          }
          onClose={() => setBillDetailId(null)}
        >
          {billDetail && billDetailTab === 'info' && (
            <div className="grid grid-cols-2 gap-3 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-4 text-[12.5px]">
              <div>
                <span className="text-[#647189]">账单来源：</span>
                <strong className="text-[#191b2e]">
                  {billDetail.sourceType ? BILL_SOURCE_LABELS[billDetail.sourceType] || billDetail.sourceType : '日常账单'}
                </strong>
              </div>
              <div>
                <span className="text-[#647189]">收付款人：</span>
                <strong className="text-[#191b2e]">{billDetail.counterpartyName}</strong>
              </div>
              <div>
                <span className="text-[#647189]">账期范围：</span>
                <span className="font-mono text-[#191b2e]">
                  {billDetail.billPeriodStart && billDetail.billPeriodEnd
                    ? `${billDetail.billPeriodStart} ~ ${billDetail.billPeriodEnd}`
                    : billDetail.billTerm || '—'}
                </span>
              </div>
              <div>
                <span className="text-[#647189]">所属小区/区域：</span>
                <span className="text-[#191b2e]">
                  {billDetail.housing?.community?.name
                    ? `${billDetail.housing.community.name}${billDetail.housing.community.areaName ? ` (${billDetail.housing.community.areaName})` : ''}`
                    : billDetail.areaName || '—'}
                </span>
              </div>
              <div>
                <span className="text-[#647189]">业务员 / 管家：</span>
                <span className="text-[#191b2e]">
                  {billDetail.salesman?.displayName || billDetail.salesmanName || '—'} / {billDetail.butler?.displayName || billDetail.butlerName || '—'}
                </span>
              </div>
              <div>
                <span className="text-[#647189]">坏账 / 逾期：</span>
                <span className="text-[#191b2e]">
                  {billDetail.isBadDebt ? '坏账' : '正常'} · {billDetail.isOverdue ? `逾期 ${billDetail.overdueDays} 天` : '未逾期'}
                </span>
              </div>
              <div className="col-span-2">
                <span className="text-[#647189]">账单备注：</span>
                <span className="text-[#475569]">{billDetail.remark || '—'}</span>
              </div>
            </div>
          )}

          {billDetail && billDetailTab === 'items' && (
            <table className="mw-qft-table">
              <thead>
                <tr>
                  <th>子项编号</th>
                  <th>费用科目</th>
                  <th>应收付金额</th>
                  <th>已核销</th>
                  <th>代金券/定金/优惠</th>
                  <th>滞纳金</th>
                  <th>承担方</th>
                  <th>备注</th>
                </tr>
              </thead>
              <tbody>
                {billDetail.items.map((it) => (
                  <tr key={it.id}>
                    <td className="font-mono text-[#526077]">{it.billItemCode}</td>
                    <td className="font-medium text-[#191b2e]">
                      {it.subjectName || FEE_LEVEL1_LABELS[it.level1Code] || '综合费用'}
                    </td>
                    <td className="font-mono font-semibold text-[#191b2e]">¥{it.amount}</td>
                    <td className="font-mono text-[#216c54]">¥{it.realAmount}</td>
                    <td className="font-mono text-[#647189]">
                      ¥{it.couponMoney} / ¥{it.earnestMoney} / ¥{it.discountMoney}
                    </td>
                    <td className="font-mono text-[#9a5b10]">¥{it.lateMoney}</td>
                    <td>{COST_BEARING_LABELS[it.costBearingParty] || it.costBearingParty}</td>
                    <td className="text-[#647189]">{it.remark || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {billDetail && billDetailTab === 'flows' && (
            <table className="mw-qft-table">
              <thead>
                <tr>
                  <th>流水号</th>
                  <th>收付方向</th>
                  <th>支付方式</th>
                  <th>核销分摊金额</th>
                  <th>终审状态</th>
                  <th>交易时间</th>
                </tr>
              </thead>
              <tbody>
                {!billDetail.flows || billDetail.flows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-[#8b8fa3]">
                      暂无关联实收付流水记录
                    </td>
                  </tr>
                ) : (
                  billDetail.flows.map((fl) => {
                    const st = FLOW_STAGE_BADGES[fl.finalAuditStatus] || FLOW_STAGE_BADGES.PENDING;
                    return (
                      <tr key={fl.id}>
                        <td className="font-mono font-semibold text-[#245ce5]">{fl.serialNumber}</td>
                        <td>{fl.tradeDirection === 'PAYABLE' ? '支出' : '收入'}</td>
                        <td>{PAYMENT_METHOD_LABELS[fl.paymentMethodCode] || fl.paymentMethodCode}</td>
                        <td className="font-mono font-semibold text-[#191b2e]">¥{fl.allocatedAmount}</td>
                        <td>
                          <span className={st.className}>{st.label}</span>
                        </td>
                        <td className="font-mono text-[#647189]">{String(fl.transactionAt || '').slice(0, 16).replace('T', ' ')}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}
        </QftDetailModal>

        {/* Centered QFT 3-Tab Flow Detail Modal */}
        <QftDetailModal
          open={Boolean(flowDetail)}
          title={`流水详情 · ${flowDetail?.serialNumber || ''}`}
          subtitle={flowDetail?.propertyAddress || flowDetail?.linkedBills?.[0]?.propertyAddressSnapshot || '日常实收付流水'}
          badges={
            flowDetail
              ? (() => {
                  const finalB = FLOW_STAGE_BADGES[flowDetail.finalAuditStatus] || FLOW_STAGE_BADGES.PENDING;
                  return [
                    {
                      label: flowDetail.tradeDirection === 'PAYABLE' ? '支出流水' : '收入流水',
                      className:
                        flowDetail.tradeDirection === 'PAYABLE'
                          ? 'rounded-full border border-[#f3d9a8] bg-[#fef7ec] px-2.5 py-0.5 text-[11px] text-[#9a5b10]'
                          : 'rounded-full border border-[#bfe5d2] bg-[#edf8f2] px-2.5 py-0.5 text-[11px] text-[#216c54]',
                    },
                    { label: `终审${finalB.label}`, className: finalB.className },
                    ...(flowDetail.isReversed
                      ? [{ label: '已红冲', className: 'rounded-full border border-[#f3c9cb] bg-[#fff6f5] px-2 py-0.5 text-[11px] text-[#a43e42]' }]
                      : []),
                  ];
                })()
              : []
          }
          headerActions={
            flowDetail && (
              <>
                {flowDetail.finalAuditStatus === 'PENDING' && !flowDetail.isReversed && flowDetail.natureCode !== 'REVERSAL' && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = flowDetail;
                      setFlowDetail(null);
                      void advanceFlowStage(target);
                    }}
                    className="mw-btn-primary px-3 py-1.5 text-[12px] font-medium"
                  >
                    推进下一审级
                  </button>
                )}
                {!flowDetail.isReversed &&
                  flowDetail.natureCode !== 'REVERSAL' &&
                  hasPermission(AUTH_CODES.FINANCE_FLOW_REVERSE) && (
                    <button
                      type="button"
                      onClick={() => {
                        setModalError(null);
                        setReverseTarget(flowDetail);
                      }}
                      className="rounded-[8px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-1.5 text-[12px] text-[#a43e42]"
                    >
                      红冲该笔流水
                    </button>
                  )}
              </>
            )
          }
          tabs={[
            { key: 'basic', label: '流水信息' },
            { key: 'items', label: '核销分摊明细', count: flowDetail?.itemDetails?.length ?? 0 },
            { key: 'audit', label: '四级财务审批' },
          ]}
          activeTab={flowDetailTab}
          onTabChange={(k) => setFlowDetailTab(k as typeof flowDetailTab)}
          rightRail={
            flowDetail && (
              <div className="space-y-3 text-[12px]">
                <div className="rounded-lg border border-[#e2e8f0] bg-white p-3">
                  <div className="mb-2 font-semibold text-[#191b2e]">流水交易摘要</div>
                  <div className="space-y-1.5 text-[#475569]">
                    <div className="flex justify-between">
                      <span>交易金额</span>
                      <span className="font-mono font-semibold text-[#191b2e]">¥{flowDetail.tradeAmount}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>支付方式</span>
                      <span className="text-[#191b2e]">{PAYMENT_METHOD_LABELS[flowDetail.paymentMethodCode] || flowDetail.paymentMethodCode}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>商户账号</span>
                      <span className="text-[#191b2e]">{flowDetail.walletName || '默认账户'}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>交易时间</span>
                      <span className="font-mono text-[#191b2e]">{String(flowDetail.transactionAt || '').slice(0, 16).replace('T', ' ')}</span>
                    </div>
                  </div>
                </div>
              </div>
            )
          }
          onClose={() => setFlowDetail(null)}
        >
          {flowDetail && flowDetailTab === 'basic' && (
            <div className="grid grid-cols-2 gap-3 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-4 text-[12.5px]">
              <div>
                <span className="text-[#647189]">流水号：</span>
                <strong className="font-mono text-[#191b2e]">{flowDetail.serialNumber}</strong>
              </div>
              <div>
                <span className="text-[#647189]">归属门店：</span>
                <span className="text-[#191b2e]">{flowDetail.storeName || '—'}</span>
              </div>
              <div>
                <span className="text-[#647189]">收付款人：</span>
                <strong className="text-[#191b2e]">{flowDetail.counterpartyName || flowDetail.linkedBills?.[0]?.counterpartyName || '—'}</strong>
              </div>
              <div>
                <span className="text-[#647189]">房源编号：</span>
                <span className="font-mono text-[#191b2e]">{flowDetail.houseCode || '—'}</span>
              </div>
              <div>
                <span className="text-[#647189]">流水来源：</span>
                <span className="text-[#191b2e]">
                  {flowDetail.sourceType ? BILL_SOURCE_LABELS[flowDetail.sourceType] || flowDetail.sourceType : flowDetail.natureCode === 'REVERSAL' ? '红冲调整' : '日常核销'}
                </span>
              </div>
              <div>
                <span className="text-[#647189]">账单应收日：</span>
                <span className="font-mono text-[#191b2e]">{flowDetail.billTradeDate || '—'}</span>
              </div>
              <div className="col-span-2">
                <span className="text-[#647189]">关联账单号：</span>
                <span className="font-mono text-[#245ce5]">
                  {flowDetail.linkedBills?.map((lb) => lb.billCode).join('、') || '—'}
                </span>
              </div>
              <div className="col-span-2">
                <span className="text-[#647189]">流水备注：</span>
                <span className="text-[#475569]">{flowDetail.remark || '—'}</span>
              </div>
            </div>
          )}

          {flowDetail && flowDetailTab === 'items' && (
            <table className="mw-qft-table">
              <thead>
                <tr>
                  <th>费用科目</th>
                  <th>分摊核销金额</th>
                  <th>备注</th>
                </tr>
              </thead>
              <tbody>
                {!flowDetail.itemDetails || flowDetail.itemDetails.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="px-4 py-8 text-center text-[#8b8fa3]">
                      暂无分摊明细记录
                    </td>
                  </tr>
                ) : (
                  flowDetail.itemDetails.map((item, idx) => (
                    <tr key={`${item.subjectName}-${idx}`}>
                      <td className="font-medium text-[#191b2e]">{item.subjectName}</td>
                      <td className="font-mono font-semibold text-[#191b2e]">¥{item.allocatedAmount}</td>
                      <td className="text-[#647189]">{item.remark || '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {flowDetail && flowDetailTab === 'audit' && (
            <div className="grid grid-cols-2 gap-3">
              {[
                { label: '财务初审', status: flowDetail.auditStatus },
                { label: '财务复核', status: flowDetail.reviewStatus },
                { label: '出纳复核', status: flowDetail.cashierStatus },
                { label: '财务终审', status: flowDetail.finalAuditStatus },
              ].map((st) => {
                const badge = FLOW_STAGE_BADGES[st.status] || FLOW_STAGE_BADGES.PENDING;
                return (
                  <div key={st.label} className="flex items-center justify-between rounded-lg border border-[#e2e8f0] bg-[#f8fafc] px-4 py-3">
                    <span className="font-medium text-[#191b2e]">{st.label}</span>
                    <span className={badge.className}>{badge.label}</span>
                  </div>
                );
              })}
            </div>
          )}
        </QftDetailModal>

        {/* Settle Modal */}
        {settleTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleSettle(e)} className="w-full max-w-md space-y-4 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">核销平账 — {settleTarget.billCode}</h3>
              {renderModalError()}
              <div>
                <label className="text-[12px] font-medium text-[#526077]">核销金额 (当前欠款 ¥{settleTarget.debtAmount})</label>
                <input required value={settleAmount} onChange={(e) => setSettleAmount(e.target.value)} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-3 text-[13px] font-mono" />
              </div>
              <div>
                <label className="text-[12px] font-medium text-[#526077]">收支方式</label>
                <MwSelect
                  size="md"
                  value={settleMethod}
                  onChange={(e) => setSettleMethod(e.target.value)}
                  className="mt-1 w-full"
                >
                  <option value="wechat_pay">微信线上支付</option>
                  <option value="alipay">支付宝</option>
                  <option value="bank_transfer">银行转账</option>
                </MwSelect>
              </div>
              <div>
                <label className="text-[12px] font-medium text-[#526077]">付款回单 / 凭证图片 URL（开启收款凭证策略时必填）</label>
                <input
                  placeholder="https://oss.example.com/receipts/001.jpg"
                  value={settleEvidenceUrl}
                  onChange={(e) => setSettleEvidenceUrl(e.target.value)}
                  className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-3 text-[12px]"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setSettleTarget(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
                  取消
                </button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">
                  幂等确认入账
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Manual Bill Modal */}
        {createBillOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleCreateManualBill(e)} className="w-full max-w-lg space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">手工制单记账</h3>
              {renderModalError()}
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">收付方向</label>
                  <MwSelect
                    size="md"
                    value={billCreateForm.tradeDirection}
                    onChange={(e) => setBillCreateForm({ ...billCreateForm, tradeDirection: e.target.value as 'RECEIVABLE' | 'PAYABLE' })}
                    className="mt-1 w-full"
                  >
                    <option value="RECEIVABLE">应收账单</option>
                    <option value="PAYABLE">应付账单</option>
                  </MwSelect>
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">对象类型</label>
                  <MwSelect
                    size="md"
                    value={billCreateForm.counterpartyType}
                    onChange={(e) => setBillCreateForm({ ...billCreateForm, counterpartyType: e.target.value as 'TENANT' | 'LANDLORD' | 'OTHER' })}
                    className="mt-1 w-full"
                  >
                    <option value="TENANT">租客</option>
                    <option value="LANDLORD">房东</option>
                    <option value="OTHER">其他</option>
                  </MwSelect>
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">费用科目</label>
                  <MwSelect
                    size="md"
                    value={billCreateForm.feeSubjectId || feeSubjects?.[0]?.id || ''}
                    onChange={(e) => setBillCreateForm({ ...billCreateForm, feeSubjectId: e.target.value })}
                    className="mt-1 w-full"
                  >
                    {feeSubjects?.map((s) => (
                      <option key={s.id} value={s.id}>
                        [{s.groupCode}] {s.subjectName}
                      </option>
                    ))}
                  </MwSelect>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">收付款人姓名</label>
                  <input required value={billCreateForm.counterpartyName} onChange={(e) => setBillCreateForm({ ...billCreateForm, counterpartyName: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">关联房源/地址摘要</label>
                  <input placeholder="如：云栖公馆 1栋302室" value={billCreateForm.propertyAddressSnapshot} onChange={(e) => setBillCreateForm({ ...billCreateForm, propertyAddressSnapshot: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">金额 (元)</label>
                  <input required value={billCreateForm.amount} onChange={(e) => setBillCreateForm({ ...billCreateForm, amount: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px] font-mono" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">应收付日期</label>
                  <input type="date" required value={billCreateForm.tradeDate} onChange={(e) => setBillCreateForm({ ...billCreateForm, tradeDate: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">费用备注</label>
                  <input value={billCreateForm.remark} onChange={(e) => setBillCreateForm({ ...billCreateForm, remark: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">账期开始</label>
                  <input type="date" value={billCreateForm.billPeriodStart} onChange={(e) => setBillCreateForm({ ...billCreateForm, billPeriodStart: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">账期结束</label>
                  <input type="date" value={billCreateForm.billPeriodEnd} onChange={(e) => setBillCreateForm({ ...billCreateForm, billPeriodEnd: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
              </div>
              <div className="rounded-[10px] border border-[#e3ebf5] bg-[#f8fbff] p-3">
                <label className="flex cursor-pointer items-center gap-2 text-[12px] font-medium text-[#191b2e]">
                  <input
                    type="checkbox"
                    checked={billCreateForm.settleImmediately}
                    onChange={(e) => setBillCreateForm({ ...billCreateForm, settleImmediately: e.target.checked })}
                  />
                  已收/已付（制单同时平账并自动生成实收付流水）
                </label>
                {billCreateForm.settleImmediately && (
                  <div className="mt-2">
                    <label className="text-[11px] text-[#526077]">收支方式</label>
                    <MwSelect
                      size="sm"
                      value={billCreateForm.paymentMethodCode}
                      onChange={(e) => setBillCreateForm({ ...billCreateForm, paymentMethodCode: e.target.value })}
                      className="mt-1 w-full"
                    >
                      <option value="wechat_pay">微信线上支付</option>
                      <option value="alipay">支付宝</option>
                      <option value="bank_transfer">银行转账</option>
                      <option value="cash">现金</option>
                    </MwSelect>
                  </div>
                )}
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setCreateBillOpen(false)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
                  取消
                </button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">
                  确认制单
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Excel Import Modal (Bills / Flow Remarks / Payouts) */}
        {importModalKind && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <div className="w-full max-w-lg space-y-4 rounded-[20px] bg-white p-6 shadow-2xl">
              <div className="flex items-center justify-between">
                <h3 className="text-[16px] font-semibold text-[#191b2e]">
                  {importModalKind === 'bills'
                    ? '批量导入账单（全房通模板对齐）'
                    : importModalKind === 'flowRemarks'
                      ? '导入实收付流水备注'
                      : '文件批量代付导入'}
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    setImportModalKind(null);
                    setImportResult(null);
                  }}
                  className="rounded-lg p-1.5 text-[#8b8fa3] hover:bg-[#f3f6fa]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {renderModalError()}

              <div className="rounded-[12px] border border-[#dce4ec] bg-[#f8fbff] p-3.5 text-[12px] text-[#526077]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>第 1 步：下载标准 Excel 模板，按列填报（保留首行表头）。</span>
                  <button
                    type="button"
                    onClick={() => {
                      const path =
                        importModalKind === 'bills'
                          ? '/api/v1/finance/bills/import-template'
                          : importModalKind === 'flowRemarks'
                            ? '/api/v1/finance/flows/remark-template'
                            : '/api/v1/finance/payouts/import-template';
                      const fallback =
                        importModalKind === 'bills'
                          ? '账单批量导入模板.xlsx'
                          : importModalKind === 'flowRemarks'
                            ? '流水备注导入模板.xlsx'
                            : '文件批量代付模板.xlsx';
                      void apiDownloadFile(path, fallback);
                    }}
                    className="mw-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    下载导入模板
                  </button>
                </div>
              </div>

              <div className="rounded-[12px] border border-dashed border-[#c7d3e3] bg-[#fafcff] p-4 text-center">
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-[10px] bg-[#245ce5] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#1c4bc4]">
                  <Upload className="h-4 w-4" />
                  {importUploading ? '正在解析并入库...' : '选择 Excel 文件并上传导入'}
                  <input
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    disabled={importUploading}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void handleImportExcelFile(file);
                      e.target.value = '';
                    }}
                    className="hidden"
                  />
                </label>
                <div className="mt-2 text-[11px] text-[#647189]">支持 `.xlsx` / `.xls` / `.csv`，上传后将自动校验并写入当前企业台账。</div>
              </div>

              {importResult && (
                <div className="space-y-2 rounded-[12px] border border-[#bce3d4] bg-[#f4fbf8] p-3 text-[12px] text-[#1f5c47]">
                  <div className="font-semibold">{importResult.summary}</div>
                  {importResult.errors && importResult.errors.length > 0 && (
                    <div className="max-h-32 space-y-1 overflow-y-auto rounded bg-white/80 p-2 text-[11px] text-[#a43e42]">
                      {importResult.errors.map((errItem, idx) => (
                        <div key={idx}>第 {errItem.rowNo} 行：{errItem.message}</div>
                      ))}
                    </div>
                  )}
                  {importResult.notFound && importResult.notFound.length > 0 && (
                    <div className="max-h-24 overflow-y-auto rounded bg-white/80 p-2 text-[11px] text-[#9a5b10]">
                      未匹配到的财务流水号：{importResult.notFound.join('、')}
                    </div>
                  )}
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setImportModalKind(null);
                    setImportResult(null);
                  }}
                  className="mw-btn-secondary px-4 py-2 text-[13px]"
                >
                  关闭
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Reverse Flow Modal */}
        {reverseTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleReverseFlow(e)} className="w-full max-w-md space-y-4 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#a43e42]">反平账红冲 — {reverseTarget.serialNumber}</h3>
              {renderModalError()}
              <p className="text-[12px] leading-relaxed text-[#4f5368]">
                红冲将生成不可变负向冲正记录，重新打开关联账单欠款，并向顶部「高敏待办」推送强制已读审计提醒。
              </p>
              <div>
                <label className="text-[12px] font-medium text-[#526077]">红冲原因（必填，至少4字）</label>
                <input required minLength={4} value={reverseReason} onChange={(e) => setReverseReason(e.target.value)} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-3 text-[13px]" />
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setReverseTarget(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
                  取消
                </button>
                <button type="submit" className="rounded-[8px] bg-[#a43e42] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#8d3337]">
                  确认红冲
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Submit 4-stage Payout Modal */}
        {payoutOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleSubmitPayout(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">提交四段净额守恒代付单</h3>
              {renderModalError()}
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="text-[11px] text-[#526077]">应付金额</label>
                  <input value={payoutForm.shouldAmount} onChange={(e) => setPayoutForm({ ...payoutForm, shouldAmount: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 text-[13px] font-mono" />
                </div>
                <div>
                  <label className="text-[11px] text-[#526077]">平台费</label>
                  <input value={payoutForm.platformFee} onChange={(e) => setPayoutForm({ ...payoutForm, platformFee: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 text-[13px] font-mono" />
                </div>
                <div>
                  <label className="text-[11px] text-[#526077]">通道费</label>
                  <input value={payoutForm.channelFee} onChange={(e) => setPayoutForm({ ...payoutForm, channelFee: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 text-[13px] font-mono" />
                </div>
              </div>
              <div className="rounded-[8px] border border-[#bfe5d2] bg-[#edf8f2] px-3 py-2 text-[12px] font-semibold text-[#216c54]">
                实际出款净额校验值：¥{computedNet}
              </div>
              <div>
                <label className="text-[12px] text-[#526077]">收款人姓名</label>
                <input value={payoutForm.payeeName} onChange={(e) => setPayoutForm({ ...payoutForm, payeeName: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              <div>
                <label className="text-[12px] text-[#526077]">银行卡号 (自动 AES-256-GCM 加密存库)</label>
                <input value={payoutForm.bankAccountNo} onChange={(e) => setPayoutForm({ ...payoutForm, bankAccountNo: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px] font-mono" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setPayoutOpen(false)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
                  取消
                </button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">
                  确认代付排队
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Apply Invoice Modal */}
        {invoiceOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleCreateInvoice(e)} className="w-full max-w-md space-y-3.5 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">申请电子发票</h3>
              {renderModalError()}
              <div>
                <label className="text-[12px] text-[#526077]">发票抬头</label>
                <input required value={invoiceForm.buyerTitle} onChange={(e) => setInvoiceForm({ ...invoiceForm, buyerTitle: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              <div>
                <label className="text-[12px] text-[#526077]">纳税人识别号</label>
                <input required value={invoiceForm.buyerTaxNo} onChange={(e) => setInvoiceForm({ ...invoiceForm, buyerTaxNo: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px] font-mono" />
              </div>
              <div>
                <label className="text-[12px] text-[#526077]">开票金额 (元)</label>
                <input required value={invoiceForm.invoiceAmount} onChange={(e) => setInvoiceForm({ ...invoiceForm, invoiceAmount: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px] font-mono" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setInvoiceOpen(false)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
                  取消
                </button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">
                  提交申请
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Edit Unpaid Bill Modal */}
        {editBillTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleEditBill(e)} className="w-full max-w-md space-y-3.5 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">修改未结账单 — {editBillTarget.billCode}</h3>
              {renderModalError()}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[12px] text-[#526077]">调整后应收/付金额 (元)</label>
                  <input required value={editBillForm.receivableAmount} onChange={(e) => setEditBillForm({ ...editBillForm, receivableAmount: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 font-mono text-[13px]" />
                </div>
                <div>
                  <label className="text-[12px] text-[#526077]">应收付日</label>
                  <input type="date" required value={editBillForm.tradeDate} onChange={(e) => setEditBillForm({ ...editBillForm, tradeDate: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
              </div>
              <div>
                <label className="text-[12px] text-[#526077]">修改备注（计入高敏变更记录）</label>
                <input value={editBillForm.remark} onChange={(e) => setEditBillForm({ ...editBillForm, remark: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              <div className="flex gap-4 text-[12px] text-[#4f5368]">
                <label className="inline-flex items-center gap-1.5">
                  <input type="checkbox" checked={editBillForm.isBadDebt} onChange={(e) => setEditBillForm({ ...editBillForm, isBadDebt: e.target.checked })} />
                  标记坏账
                </label>
                <label className="inline-flex items-center gap-1.5">
                  <input type="checkbox" checked={editBillForm.isFrozen} onChange={(e) => setEditBillForm({ ...editBillForm, isFrozen: e.target.checked })} />
                  冻结账单
                </label>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setEditBillTarget(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">保存账单修改</button>
              </div>
            </form>
          </div>
        )}

        {/* Delete Bill Modal */}
        {deleteBillTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleDeleteBill(e)} className="w-full max-w-md space-y-3.5 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">作废未平账账单 — {deleteBillTarget.billCode}</h3>
              {renderModalError()}
              <p className="text-[12px] text-[#647189]">
                若当前「财务强控」禁止直接删除未结账单，系统将自动拦截；删除后将写入顶部「高敏待办」防吞款提醒。
              </p>
              <div>
                <label className="text-[12px] text-[#526077]">作废原因（必填）</label>
                <input required value={deleteBillReason} onChange={(e) => setDeleteBillReason(e.target.value)} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setDeleteBillTarget(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="rounded-[8px] bg-[#a43e42] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#8d3337]">确认作废删除</button>
              </div>
            </form>
          </div>
        )}

        {/* Create Merchant Wallet Modal */}
        {walletOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleCreateWallet(e)} className="w-full max-w-md space-y-3.5 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">新增企业支付商户钱包</h3>
              {renderModalError()}
              <div>
                <label className="text-[12px] text-[#526077]">归属签约主体</label>
                <MwSelect
                  size="md"
                  value={walletForm.legalSubjectId || legalSubjects?.[0]?.id || ''}
                  onChange={(e) => setWalletForm({ ...walletForm, legalSubjectId: e.target.value })}
                  className="mt-1 w-full"
                >
                  {legalSubjects?.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.subjectName}
                    </option>
                  ))}
                </MwSelect>
              </div>
              <div>
                <label className="text-[12px] text-[#526077]">商户钱包名称</label>
                <input required placeholder="如：浦东长租分账专户" value={walletForm.walletName} onChange={(e) => setWalletForm({ ...walletForm, walletName: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[12px] text-[#526077]">主商户号</label>
                  <input value={walletForm.motherMerchantNo} onChange={(e) => setWalletForm({ ...walletForm, motherMerchantNo: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 font-mono text-[12px]" />
                </div>
                <div>
                  <label className="text-[12px] text-[#526077]">子商户号</label>
                  <input value={walletForm.sonMerchantNo} onChange={(e) => setWalletForm({ ...walletForm, sonMerchantNo: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 font-mono text-[12px]" />
                </div>
              </div>
              <label className="inline-flex items-center gap-1.5 text-[12px] text-[#4f5368]">
                <input type="checkbox" checked={walletForm.isLedgerEnabled} onChange={(e) => setWalletForm({ ...walletForm, isLedgerEnabled: e.target.checked })} />
                开通多方清分分账权限
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setWalletOpen(false)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">确认创建钱包</button>
              </div>
            </form>
          </div>
        )}

        {/* Batch Settle Modal */}
        {batchSettleOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleBatchSettle(e)} className="w-full max-w-md space-y-3.5 rounded-[20px] bg-white p-6 shadow-2xl text-[12px]">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">批量核销并生成流水 ({selectedBillIds.length} 笔账单)</h3>
              {modalError && <div className="rounded-lg border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[#a43e42]">{modalError}</div>}
              <div>
                <label className="mb-1 block text-[#526077]">收付款方式</label>
                <MwSelect
                  size="md"
                  value={batchSettleForm.paymentMethodCode}
                  onChange={(e) => setBatchSettleForm({ ...batchSettleForm, paymentMethodCode: e.target.value })}
                  className="w-full"
                >
                  <option value="wechat_pay">微信线上支付</option>
                  <option value="alipay">支付宝</option>
                  <option value="bank_transfer">银行对公/对私转账</option>
                  <option value="cash">现金收讫</option>
                </MwSelect>
              </div>
              <div>
                <label className="mb-1 block text-[#526077]">实际交易时间</label>
                <input
                  type="datetime-local"
                  required
                  value={batchSettleForm.transactionAt}
                  onChange={(e) => setBatchSettleForm({ ...batchSettleForm, transactionAt: e.target.value })}
                  className="h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 font-mono"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setBatchSettleOpen(false)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">确认批量核销</button>
              </div>
            </form>
          </div>
        )}
      </div>
    </AppShell>
  );
}

export default function FinancePage() {
  return (
    <Suspense fallback={<div className="p-8 text-sm text-[#647189]">正在加载财务中心...</div>}>
      <FinanceContent />
    </Suspense>
  );
}

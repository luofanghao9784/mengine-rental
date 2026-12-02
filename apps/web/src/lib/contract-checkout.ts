import { ERROR_CODES } from '@mengine/contracts';
import type { SettlementLineRow } from '@/components/contracts/settlement-lines-editor';
import { ApiClientError } from '@/lib/api';
import { formatMoneyCell, isMoneyRedacted } from '@/lib/format';

export interface CheckoutPreview {
  contractId: string;
  depositHeld: string;
  proratedRentAmount: string;
  unpaidBillsTotal: string;
  extraDeductTotal?: string;
  extraRefundTotal?: string;
  netRefundOrCollect: string;
  settlementDirection?: 'PAY_TO_COUNTERPARTY' | 'COLLECT_FROM_COUNTERPARTY' | 'NONE';
  lifecycleVersion?: number;
  contractEnd?: string;
  propertyAddress?: string;
  canConfirmCheckout?: boolean;
  previewBillLineKeys?: string;
  splitFeeNotice?: string;
  settlement?: {
    refundLines: SettlementLineRow[];
    deductLines: SettlementLineRow[];
    moneyVisible: boolean;
  };
  unpaidBills?: Array<{
    id: string;
    billCode: string;
    billTerm: string | null;
    tradeDirection: string;
    debtAmount: string;
    tradeDate: string;
  }>;
  latestWechatCheckout?: {
    id: string;
    requestType: string;
    expectedDate: string;
    reason: string | null;
    refundAccountName: string | null;
    refundBankName: string | null;
    refundBranchName: string | null;
    refundAccountMasked: string | null;
  } | null;
  checkoutAuditRequired?: boolean;
}

export function contractCheckoutPath(contractId: string, previewBillLineKeys?: string): string {
  const query = previewBillLineKeys === undefined ? '' : `?${new URLSearchParams({ previewBillLineKeys })}`;
  return `/api/v1/contracts/${contractId}/checkout${query}`;
}

export function isCheckoutPreviewConflict(error: unknown): boolean {
  return error instanceof ApiClientError && error.status === 409 && error.code === ERROR_CODES.CONFLICT;
}

export function formatCheckoutPreviewTotal(preview?: CheckoutPreview): string | undefined {
  const total = preview?.netRefundOrCollect;
  if (total == null || isMoneyRedacted(total)) return total;
  const direction = preview?.settlementDirection;
  const label = direction === 'PAY_TO_COUNTERPARTY' ? '应退 ' :
    direction === 'COLLECT_FROM_COUNTERPARTY' ? '应收 ' : '';
  return `${label}${formatMoneyCell(total.replace(/^-/, ''))}`;
}

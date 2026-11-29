import { formatTenantCheckoutSettlementRemark, toMoneyStr } from '@mengine/domain-rules';

export interface CheckoutRemarkItem {
  tradeDirection: 'PAYABLE' | 'RECEIVABLE';
  amount: { toString(): string };
  remark?: string | null;
  feeSubject?: { subjectName?: string | null } | null;
}

/**
 * 7.3：退房结算流水备注。账单同向明细视为退还类（负数），反向明细视为收费类（正数）；
 * 顺序完全按传入的明细顺序，不按金额正负重排。
 */
export function buildCheckoutSettlementFlowRemark(
  billTradeDirection: 'PAYABLE' | 'RECEIVABLE',
  items: CheckoutRemarkItem[],
): string {
  return formatTenantCheckoutSettlementRemark(
    items.map((item) => ({
      feeName: (item.remark?.includes('：') ? item.remark.split('：')[0] : item.feeSubject?.subjectName) || '',
      amount: toMoneyStr(item.amount),
      side: item.tradeDirection === billTradeDirection ? ('REFUND' as const) : ('DEDUCT' as const),
    })),
  ).slice(0, 255);
}

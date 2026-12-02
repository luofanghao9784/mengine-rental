import { formatTenantCheckoutSettlementRemark, toMoneyStr } from '@mengine/domain-rules';

export interface CheckoutRemarkItem {
  tradeDirection: 'PAYABLE' | 'RECEIVABLE';
  amount: { toString(): string };
  remark?: string | null;
  feeSubject?: { subjectName?: string | null } | null;
}

/**
 * 7.3：租客新版退房的应付明细为退还类（负数），应收明细为收费类（正数）。
 * 旧版退房按调用方指定的方向显示。顺序完全按传入的明细顺序。
 */
export function buildCheckoutSettlementFlowRemark(
  items: CheckoutRemarkItem[],
  refundDirection: CheckoutRemarkItem['tradeDirection'] = 'PAYABLE',
): string {
  return formatTenantCheckoutSettlementRemark(
    items.map((item) => ({
      feeName: (item.remark?.includes('：') ? item.remark.split('：')[0] : item.feeSubject?.subjectName) || '',
      amount: toMoneyStr(item.amount),
      side: item.tradeDirection === refundDirection ? ('REFUND' as const) : ('DEDUCT' as const),
    })),
  ).slice(0, 255);
}

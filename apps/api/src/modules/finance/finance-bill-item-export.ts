import type { TradeDirection } from '@mengine/database';

/** 账单明细按自身方向分列，保留已格式化的核销金额（含遮蔽占位）。 */
export function billItemSettlementColumns(tradeDirection: TradeDirection, realAmountCell: string) {
  const isReceivable = tradeDirection === 'RECEIVABLE';
  return {
    tradeLabel: isReceivable ? '收' : '付',
    receivedAmount: isReceivable ? realAmountCell : '',
    paidAmount: isReceivable ? '' : realAmountCell,
  };
}

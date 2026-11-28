import { toDecimal, toMoneyStr, type DecimalInput } from './money';

/** 分公司之间借款预留相对方类型。当前业务不会产生此类账单。 */
export const ARREARS_COUNTERPARTY_BRANCH = 'BRANCH_COMPANY';

export type ArrearsCategory = 'OTHER_TO_US' | 'US_TO_OTHER' | 'INTER_BRANCH';

export type ArrearsRepaymentFilter = 'ALL' | 'UNPAID' | 'SETTLED' | 'BAD_DEBT';

export type ArrearsRepaymentStatus = 'UNPAID' | 'SETTLED' | 'BAD_DEBT';

/** 内部约定：坏账不计入「未还欠款总金额」。待与全房通核对。 */
export const ARREARS_BAD_DEBT_COUNTS_IN_UNPAID_TOTAL = false;

export type ArrearsBillDepositSignalInput = {
  sourceType?: string | null;
  billTerm?: string | null;
  items?: Array<{
    level2Code?: string | null;
    remark?: string | null;
    feeSubject?: { subjectName?: string | null } | null;
  }>;
};

/** 与退房预览、房源账单列表同一套押金信号口径。 */
export function arrearsBillHasDepositSignal(bill: ArrearsBillDepositSignalInput): boolean {
  if (bill.sourceType === 'DEPOSIT_EARNEST') return true;
  if (bill.sourceType === 'CONTRACT_CYCLE' && typeof bill.billTerm === 'string') {
    if (/^1\//.test(bill.billTerm) || bill.billTerm.startsWith('第1期')) return true;
  }
  if (typeof bill.billTerm === 'string' && bill.billTerm.startsWith('1/')) return true;
  return (bill.items ?? []).some((item) => {
    const code = item.level2Code ?? '';
    const remark = item.remark ?? '';
    const subjectName = item.feeSubject?.subjectName ?? '';
    return code === 'deposit' || code.toLowerCase().includes('deposit') || subjectName.includes('押') || remark.includes('押');
  });
}

export function classifyArrearsCategory(input: {
  tradeDirection: string;
  counterpartyType: string;
}): ArrearsCategory {
  if (input.counterpartyType === ARREARS_COUNTERPARTY_BRANCH) return 'INTER_BRANCH';
  if (input.tradeDirection === 'RECEIVABLE') return 'OTHER_TO_US';
  return 'US_TO_OTHER';
}

export function matchesArrearsCategory(
  category: ArrearsCategory,
  bill: { tradeDirection: string; counterpartyType: string },
): boolean {
  return classifyArrearsCategory(bill) === category;
}

export type ArrearsStatusBillInput = {
  billStatus: string;
  isBadDebt?: boolean;
  debtAmount: DecimalInput;
  /** 结清后曾逾期：末笔分摊流水入账日晚于应收付日。内部约定，待采集。 */
  settledAfterOverdue?: boolean;
};

export function resolveArrearsRepaymentStatus(bill: ArrearsStatusBillInput): ArrearsRepaymentStatus | null {
  if (bill.billStatus === 'BAD_DEBT' || bill.isBadDebt) return 'BAD_DEBT';
  if (bill.billStatus === 'SETTLED') {
    if (bill.settledAfterOverdue) return 'SETTLED';
    return null;
  }
  if (toDecimal(bill.debtAmount).greaterThan(0)) return 'UNPAID';
  return null;
}

export function matchesArrearsRepaymentFilter(filter: ArrearsRepaymentFilter, bill: ArrearsStatusBillInput): boolean {
  if (filter === 'ALL') return resolveArrearsRepaymentStatus(bill) != null;
  return resolveArrearsRepaymentStatus(bill) === filter;
}

export function matchesArrearsOverdueTerm(term: 'ALL' | 'OVERDUE' | 'NOT_OVERDUE', bill: { isOverdue: boolean; overdueDays: number }): boolean {
  if (term === 'ALL') return true;
  const overdue = bill.isOverdue || bill.overdueDays > 0;
  return term === 'OVERDUE' ? overdue : !overdue;
}

export type ArrearsSummaryRow = { debtAmount: DecimalInput; repaymentStatus: ArrearsRepaymentStatus | null };

/**
 * 「未还欠款总金额」：仅统计还款状态为未还的剩余欠款。
 * 坏账是否计入待采集；内部约定不计入。
 */
export function sumUnpaidArrearsDebt(rows: readonly ArrearsSummaryRow[]): string {
  let total = toDecimal('0.00');
  for (const row of rows) {
    if (row.repaymentStatus === 'UNPAID') {
      total = total.plus(toDecimal(row.debtAmount));
      continue;
    }
    if (row.repaymentStatus === 'BAD_DEBT' && ARREARS_BAD_DEBT_COUNTS_IN_UNPAID_TOTAL) {
      total = total.plus(toDecimal(row.debtAmount));
    }
  }
  return toMoneyStr(total);
}

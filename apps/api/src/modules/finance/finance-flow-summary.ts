import { redactAggregate, REDACTED_MONEY, toDecimal, toMoneyStr, type DecimalInput } from '@mengine/domain-rules';

type FlowSummaryItem = { tradeDirection: string; natureCode: string; tradeAmount: DecimalInput; visible: boolean };

export function summarizeFinanceFlows(flows: readonly FlowSummaryItem[]) {
  const income: Array<{ amount: DecimalInput; visible: boolean }> = [];
  const expense: typeof income = [];
  for (const flow of flows) {
    // 原单保留原方向和金额；冲正单在同一方向抵消，即使筛选只命中冲正单。
    const amount = flow.visible && flow.natureCode === 'REVERSAL' ? toDecimal(flow.tradeAmount).negated() : flow.tradeAmount;
    const items = flow.tradeDirection === 'PAYABLE' ? expense : income;
    items.push({ amount, visible: flow.visible });
  }
  const incomeTotal = redactAggregate(income);
  const expenseTotal = redactAggregate(expense);
  const balance = incomeTotal === REDACTED_MONEY || expenseTotal === REDACTED_MONEY
    ? REDACTED_MONEY
    : toMoneyStr(toDecimal(incomeTotal).minus(expenseTotal));
  return { totalCount: flows.length, incomeTotal, expenseTotal, balance };
}

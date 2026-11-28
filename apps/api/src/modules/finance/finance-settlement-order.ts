import type { FinanceBillItem, TradeDirection } from '@mengine/database';

type SettlementItem = Pick<FinanceBillItem, 'id' | 'tradeDirection' | 'level1Code' | 'level2Code'>;

const subjectOrder = ['deposit', 'rent', 'tenant_mgmt', 'electricity_fee', 'late_fee', 'overdue_rent'];

function subjectRank(code: string): number {
  const rank = subjectOrder.indexOf(code);
  return rank === -1 ? subjectOrder.length : rank;
}

/** 核销先分同向明细。同方向按科目和 ID 排序，保留原单的明细顺序。 */
export function sortBillItemsForSettlement<T extends SettlementItem>(
  bill: { tradeDirection: TradeDirection; items: T[] },
): T[] {
  return [...bill.items].sort((a, b) => {
    const aPrimary = a.tradeDirection === bill.tradeDirection ? 0 : 1;
    const bPrimary = b.tradeDirection === bill.tradeDirection ? 0 : 1;
    if (aPrimary !== bPrimary) return aPrimary - bPrimary;
    const bySubject = subjectRank(a.level2Code) - subjectRank(b.level2Code);
    if (bySubject !== 0) return bySubject;
    const byCode = `${a.level1Code}:${a.level2Code}`.localeCompare(`${b.level1Code}:${b.level2Code}`);
    return byCode || a.id.localeCompare(b.id);
  });
}

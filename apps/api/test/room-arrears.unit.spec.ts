import { describe, expect, it } from 'vitest';
import { resolveRoomArrearsDates } from '../src/modules/finance/bill-balance';

describe('房间欠费发生日（#269）', () => {
  it.each([
    { now: '2032-10-27T15:59:59Z', tradeDate: undefined, itemTradeDate: undefined, expectedBillDate: '2032-10-27', expectedItemDate: '2032-10-27' },
    { now: '2032-10-27T16:00:00Z', tradeDate: undefined, itemTradeDate: undefined, expectedBillDate: '2032-10-28', expectedItemDate: '2032-10-28' },
    { now: '2032-10-27T16:00:00Z', tradeDate: '2032-10-26', itemTradeDate: undefined, expectedBillDate: '2032-10-26', expectedItemDate: '2032-10-26' },
    { now: '2032-10-27T16:00:00Z', tradeDate: '2032-10-26', itemTradeDate: '2032-10-25', expectedBillDate: '2032-10-26', expectedItemDate: '2032-10-25' },
  ])('在 $now 入账，账单发生日为 $expectedBillDate，明细发生日为 $expectedItemDate', ({
    now, tradeDate, itemTradeDate, expectedBillDate, expectedItemDate,
  }) => {
    const item = { feeSubjectId: '测试-勿用-科目', amount: '50.00', itemTradeDate };
    expect(resolveRoomArrearsDates({ tradeDate, items: [item] }, new Date(now))).toEqual({
      tradeDate: expectedBillDate,
      items: [{ ...item, itemTradeDate: expectedItemDate }],
    });
  });
});

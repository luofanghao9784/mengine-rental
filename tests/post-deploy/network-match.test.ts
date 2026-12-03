import { expect, it } from 'vitest';
import { billQuery, findFinishedCall, type Call } from './network-match.js';

const billCode = '测试-勿用-ZD-1234567-ABCD';

function billCall(id: string, keyword: string | null, quickFilter: string | null, method = 'GET'): Call {
  const query = new URLSearchParams();
  if (keyword !== null) query.set('keyword', keyword);
  if (quickFilter !== null) query.set('quickFilter', quickFilter);
  return { id, endpoint: 'bills', method, path: '/api/v1/finance/bills', query, body: null, status: 200, finished: true };
}

it.each([
  { tab: '全部', quickFilter: null, otherFilter: 'PENDING_RECV' },
  { tab: '待收', quickFilter: 'PENDING_RECV', otherFilter: null },
] as const)('$tab：无关账单先完成时仍等待完整单号和正确筛选的响应', ({ quickFilter, otherFilter }) => {
  const target = billCall('目标查询', billCode, quickFilter);
  target.finished = false;
  const directionFilter = billCall('相同单号但按收付方向筛选', billCode, null);
  directionFilter.query.set('tradeDirection', 'RECEIVABLE');
  const calls = [
    billCall('游标前同一查询', billCode, quickFilter),
    billCall('无关键词', null, quickFilter),
    billCall('不完整的单号', billCode.slice(0, -1), quickFilter),
    billCall('相同单号但筛选不符', billCode, otherFilter),
    directionFilter,
    billCall('相同参数但方法不符', billCode, quickFilter, 'OPTIONS'),
    target,
  ];
  const matches = billQuery(billCode, quickFilter);

  expect(findFinishedCall(calls, 1, 'bills', matches)).toBeUndefined();
  target.finished = true;
  expect(findFinishedCall(calls, 1, 'bills', matches)).toBe(target);
});

it('相同查询重复发出时等待首笔匹配请求，保留其失败状态供断言', () => {
  const first = billCall('先发', billCode, null);
  first.finished = false;
  first.status = 500;
  const calls = [first, billCall('后发先完成', billCode, null)];
  const matches = billQuery(billCode, null);

  expect(findFinishedCall(calls, 0, 'bills', matches)).toBeUndefined();
  first.finished = true;
  expect(findFinishedCall(calls, 0, 'bills', matches)).toBe(first);
});

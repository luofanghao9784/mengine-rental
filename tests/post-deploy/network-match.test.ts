import { expect, it, vi } from 'vitest';
import { openContractAction, type NetworkLog } from './browser.js';
import { billQuery, findFinishedCall, type Call } from './network-match.js';

vi.mock('../e2e/lib/env.js', () => ({ DEMO_IDS: {}, WEB_BASE_URL: 'https://example.invalid' }));
vi.mock('node:timers/promises', () => ({
  setTimeout: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
}));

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

it.each(['目标行', '空态', '未刷新'])('原列表有同名行时合同操作仍等本次请求与渲染：%s', async (outcome) => {
  const rental = { label: '测试-勿用-原', contractNo: '测试-勿用-HT-001' };
  const tenant = `${rental.label}租客`;
  const requestId = '测试-勿用-本次合同搜索';
  const list = '[data-tenant-contract-list]';
  const results = `${list} tbody[data-contract-list-request-id="${requestId}"]`;
  let rendered = false;
  const browser = {
    fill: vi.fn(async () => {}),
    click: vi.fn(async () => {}),
    waitForText: vi.fn(async () => {}),
    async evaluate<T>(_fn: string | ((...args: never[]) => T), ...args: unknown[]): Promise<T> {
      const [scope, , labels] = args as [string, string, string[]];
      // 初始列表恰好已有同名行；只有最新响应提交后才出现带本次请求号的表体。
      const fresh = outcome === '空态' ? '暂无租客合同' : tenant;
      const visible = scope === results ? (rendered ? [fresh] : []) : ['搜索', tenant, '更多', '换房'];
      const label = visible.find((text) => labels.includes(text));
      return label as T;
    },
  };
  const call: Call = {
    id: '测试-勿用-CDP请求', endpoint: 'contract-list', method: 'GET', path: '/api/v1/contracts',
    query: new URLSearchParams({ rentType: 'TENANT_RECEIVABLE', keyword: rental.contractNo, page: '1' }),
    body: null, status: 200,
  };
  let finish!: (call: Call) => void;
  const finished = new Promise<Call>((resolve) => { finish = resolve; });
  const network = {
    mark: vi.fn(() => 1),
    next: vi.fn<NetworkLog['next']>(() => finished),
    async envelope<T>() { return { data: [] as T, meta: { requestId } }; },
  };

  vi.useFakeTimers();
  try {
    const operation = openContractAction(browser, rental, '换房', network);
    // 在推进时钟前接住拒绝；最后按场景硬断言结果。
    const result = operation.then(() => null, (error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.click).toHaveBeenCalledTimes(1);
    expect(network.mark.mock.invocationCallOrder[0]).toBeLessThan(browser.click.mock.invocationCallOrder[0]);
    expect(network.next).toHaveBeenCalledWith(1, 'contract-list', expect.any(String), expect.any(Function), Date.now() + 8_000);
    const [, , , matches] = network.next.mock.calls[0];
    expect(matches(call)).toBe(true);
    for (const unrelated of [
      { ...call, method: 'OPTIONS' },
      { ...call, path: '/api/v1/contracts/summary-counts' },
      { ...call, query: new URLSearchParams({ rentType: 'TENANT_RECEIVABLE', page: '1' }) },
      { ...call, query: new URLSearchParams({ rentType: 'TENANT_RECEIVABLE', keyword: '测试-勿用-其他单号', page: '1' }) },
      { ...call, query: new URLSearchParams({ rentType: 'LANDLORD_PAYABLE', keyword: rental.contractNo, page: '1' }) },
      { ...call, query: new URLSearchParams({ rentType: 'TENANT_RECEIVABLE', keyword: rental.contractNo, page: '2' }) },
    ]) expect(matches(unrelated)).toBe(false);

    await vi.advanceTimersByTimeAsync(7_850);
    finish({ ...call, finished: true });
    await vi.advanceTimersByTimeAsync(50);
    expect(browser.click).toHaveBeenCalledTimes(1);

    // 空态也必须来自本次响应；未刷新时只能使用原预算剩余的 100 毫秒。
    rendered = outcome !== '未刷新';
    await vi.advanceTimersByTimeAsync(100);
    if (outcome === '目标行') {
      await expect(result).resolves.toBeNull();
      expect(browser.click).toHaveBeenCalledTimes(3);
      expect(browser.waitForText).toHaveBeenCalledExactlyOnceWith(`租客换房 — ${rental.contractNo}`);
    } else {
      const expected = outcome === '空态' ? '已刷新，应包含目标租客行' : '期望目标出现，实际未出现';
      await expect(result).resolves.toMatchObject({ message: expect.stringContaining(expected) });
      expect(browser.click).toHaveBeenCalledTimes(1);
      expect(browser.waitForText).not.toHaveBeenCalled();
    }
  } finally {
    vi.useRealTimers();
  }
});

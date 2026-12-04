export type Endpoint = 'checkout-preview' | 'checkout' | 'exchange' | 'bills' | 'bill-update' | 'room-arrears' | 'work-context'
  | 'register-tenant' | 'tenant' | 'next-code' | 'contract-list';

export interface Call {
  id: string;
  endpoint: Endpoint;
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
  status?: number;
  finished?: boolean;
}

export type RequestMatch = (request: Pick<Call, 'method' | 'path' | 'query' | 'body'>) => boolean;

export function findFinishedCall(calls: readonly Call[], from: number, endpoint: Endpoint, matches: RequestMatch) {
  // 先锁定首笔符合条件的请求，避免后发的相同请求掩盖它的响应。
  const first = calls.slice(from).find((entry) => entry.endpoint === endpoint && matches(entry));
  return first?.finished ? first : undefined;
}

export function billQuery(code: string, quickFilter: 'PENDING_RECV' | null): RequestMatch {
  return ({ method, query }) => method === 'GET' &&
    query.get('keyword') === code &&
    query.get('quickFilter') === quickFilter &&
    query.get('tradeDirection') === null;
}

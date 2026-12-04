import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect } from 'vitest';
import { CdpBrowser } from '../e2e/lib/cdp-browser.js';
import { DEMO_IDS, WEB_BASE_URL } from '../e2e/lib/env.js';
import type { Rental } from './fixtures.js';
import { findFinishedCall, type Call, type Endpoint, type RequestMatch } from './network-match.js';

export const dialog = 'div.fixed.inset-0 > div:has(h3)';
const roomMenu = '[aria-label="更多行操作"]';
const target = '[data-post-deploy-target]';
const waitTimeoutMs = 8_000;

// 同步等待异步渲染或 Network 事件。
async function waitFor<T>(step: string, read: () => T | Promise<T>, deadline = Date.now() + waitTimeoutMs): Promise<NonNullable<T>> {
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    const remaining = deadline - Date.now();
    if (remaining > 0) await delay(Math.min(50, remaining));
  }
  throw new Error(`${step}：期望目标出现，实际未出现`);
}

async function locate(
  browser: Pick<CdpBrowser, 'evaluate'>, scope: string, selector: string, text: string | readonly string[],
  parent?: string, deadline?: number,
) {
  const labels = typeof text === 'string' ? [text] : text;
  const label = await waitFor(`${scope} → ${labels.join(' / ')}`, () => browser.evaluate((scope, selector, labels, parent) => {
    const elements = Array.from(document.querySelectorAll<HTMLElement>(`${scope} ${selector}`));
    const element = elements.find((el) =>
      labels.includes(el.innerText.trim()) && el.getClientRects().length && getComputedStyle(el).visibility === 'visible',
    );
    const match = parent ? element?.closest(parent) : element;
    if (!element || !match) return undefined;
    document.querySelector('[data-post-deploy-target]')?.removeAttribute('data-post-deploy-target');
    match.setAttribute('data-post-deploy-target', '');
    return element.innerText.trim();
  }, scope, selector, labels, parent), deadline);
  return { selector: target, label };
}

export async function clickText(
  browser: Pick<CdpBrowser, 'evaluate' | 'click'>, scope: string, text: string | readonly string[], selector = 'button:not(:disabled)',
) {
  const { selector: button, label } = await locate(browser, scope, selector, text);
  await browser.click(button);
  return label;
}

type MwOptionTarget = { text: string } | { value: string };

interface ClickedMwOption {
  listboxId: string;
  label: string;
  previousLabel: string;
}

export async function selectMwOption(
  browser: Pick<CdpBrowser, 'evaluate'>,
  scope: string,
  trigger: { text: string } | { selector: string },
  option: MwOptionTarget,
): Promise<string> {
  const selector = 'selector' in trigger ? trigger.selector : 'button[role="combobox"]';
  const triggerText = 'text' in trigger ? trigger.text : null;
  const optionName = 'text' in option ? option.text : option.value;
  let clickedOption: ClickedMwOption | null = null;

  const confirmed = await waitFor(`选择下拉：${scope} → ${triggerText ?? selector} → ${optionName}`, async () => {
    const match = await browser.evaluate((
      scope: string, selector: string, triggerText: string | null, option: MwOptionTarget, clicked: ClickedMwOption | null,
    ) => {
      const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(`${scope} ${selector}`));
      if (clicked) {
        const listbox = document.getElementById(clicked.listboxId);
        const button = buttons.find((el) => el.getAttribute('aria-controls') === clicked.listboxId);
        if (!listbox || (clicked.label !== clicked.previousLabel && button?.innerText.trim() === clicked.label)) {
          return clicked;
        }
        return;
      }

      const visible = (el: HTMLElement) =>
        el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible';
      const button = buttons.find((el) =>
        !el.matches(':disabled') && visible(el) && (triggerText === null || el.innerText.trim() === triggerText),
      );
      if (!button) return;

      const listboxId = button.getAttribute('aria-controls') ?? '';
      const listbox = document.getElementById(listboxId);
      if (button.getAttribute('aria-expanded') !== 'true' || !listbox?.matches('[role="listbox"]')) {
        // 同一页面调用里检查并点开，避免 browser.click 额外等待或滚动后切换菜单。
        button.click();
        return;
      }

      const options = Array.from(listbox.querySelectorAll<HTMLElement>('[role="option"]:not(:disabled)'));
      const item = options.find((el) => visible(el) && (
        'text' in option ? el.innerText.trim() === option.text : el.getAttribute('data-value') === option.value
      ));
      if (!item) return;
      const label = item.innerText.trim();
      const previousLabel = button.innerText.trim();
      item.click();
      return { listboxId, label, previousLabel };
    }, scope, selector, triggerText, option, clickedOption);

    if (!match) return;
    if (clickedOption) return match;
    clickedOption = match;
  });
  return confirmed.label;
}

export async function field(browser: CdpBrowser, scope: string, label: string, control: 'input' | 'textarea' = 'input') {
  const { selector: marker } = await locate(browser, scope, 'label', label);
  return `${scope} :has(> label${marker}) > ${control}`;
}

export function fieldValue(browser: CdpBrowser, selector: string) {
  return browser.evaluate((sel) => document.querySelector<HTMLInputElement>(sel)?.value ?? null, selector);
}

export async function readText(browser: CdpBrowser, selector: string) {
  await browser.waitForSelector(selector);
  return browser.evaluate((sel) => document.querySelector<HTMLElement>(sel)?.innerText.trim(), selector);
}

export async function openRoomAction(browser: CdpBrowser, rental: Rental, action: string) {
  await browser.fill('input[aria-label="综合查询"]', rental.houseCode);
  await waitFor(`${rental.label} 房态卡`, () => browser.evaluate((label) => {
    const card = Array.from(document.querySelectorAll<HTMLElement>('[data-qft-rent-business-type] div[role="button"]'))
      .find((el) => el.innerText.includes(label) && el.querySelector('button[aria-label="更多"]'));
    if (!card) return false;
    document.querySelector('[data-post-deploy-target]')?.removeAttribute('data-post-deploy-target');
    card.setAttribute('data-post-deploy-target', '');
    return true;
  }, rental.label));
  await browser.click(`${target} button[aria-label="更多"]`);
  await clickText(browser, roomMenu, action);
  await browser.waitForText(`— ${rental.houseCode}`);
}

export async function openRoomPage(browser: CdpBrowser) {
  await browser.goto(`${WEB_BASE_URL}/renting/exclusive-house`);
  await browser.click('[data-qft-rent-business-type] button[aria-label="房态图"]');
}

export async function openContractCheckout(browser: CdpBrowser, rental: Rental, network: NetworkLog) {
  await openContractAction(browser, rental, '退房', network);
}

export async function openContractAction(
  browser: Pick<CdpBrowser, 'fill' | 'evaluate' | 'click' | 'waitForText'>,
  rental: Pick<Rental, 'contractNo' | 'label'>,
  action: '换房' | '退房',
  network: Pick<NetworkLog, 'mark' | 'next' | 'envelope'>,
) {
  const list = '[data-tenant-contract-list]';
  await browser.fill(`${list} input[aria-label="综合查询"]`, rental.contractNo);
  const from = network.mark();
  await clickText(browser, list, '搜索');
  // 请求结束与表体提交共用原来的 8 秒；旧列表即使含同名租客也不能作为本次结果。
  const deadline = Date.now() + waitTimeoutMs;
  const step = `按合同号 ${rental.contractNo} 搜索租客合同`;
  const call = await network.next(from, 'contract-list', step, ({ method, path, query }) =>
    method === 'GET' && path === '/api/v1/contracts' && query.get('rentType') === 'TENANT_RECEIVABLE' &&
    query.get('keyword') === rental.contractNo && query.get('page') === '1', deadline);
  expect(call.status, `${step} HTTP`).toBe(200);
  const { meta: { requestId } } = await network.envelope(call);
  expect(requestId, `${step} 响应请求号`).toBeTruthy();
  const results = `${list} tbody[data-contract-list-request-id=${JSON.stringify(requestId)}]`;
  const tenant = `${rental.label}租客`;
  const { selector: row, label } = await locate(browser, results, 'td', [tenant, '暂无租客合同'], 'tr', deadline);
  expect(label, `${step} 已刷新，应包含目标租客行`).toBe(tenant);
  await clickText(browser, row, '更多');
  await clickText(browser, '[data-row-menu]', action);
  await browser.waitForText(`租客${action} — ${rental.contractNo}`);
}

export async function switchToPudong(browser: CdpBrowser, network: NetworkLog) {
  await browser.click('button[aria-label="城市树多选"]');
  const tree = '[data-testid="qft-city-tree"]';
  await browser.waitForSelector(tree);
  const stores = await browser.evaluate((scope) => Array.from(
    document.querySelectorAll<HTMLInputElement>(`${scope} .ml-5 input[type="checkbox"]`),
    (input) => ({ label: input.getAttribute('aria-label') ?? '', checked: input.checked }),
  ), tree);
  const pudong = stores.find(({ label }) => label.includes('浦东'));
  if (!pudong) throw new Error('切换门店：城市树中未找到浦东门店');
  for (const store of stores) {
    if (store.checked !== (store === pudong)) {
      await browser.click(`${tree} input[aria-label=${JSON.stringify(store.label)}]`);
    }
  }
  const cursor = network.mark();
  await clickText(browser, tree, '确定');
  const call = await network.next(cursor, 'work-context', '切换工作上下文', ({ method }) => method === 'PUT');
  expect(call.status, '切换工作上下文 HTTP').toBe(200);
  expect(call.body, '切换工作上下文请求体').toEqual({ mode: 'STORE', storeId: DEMO_IDS.storePudong });
  const storeButton = 'button[aria-label="工作门店"]';
  await waitFor('顶栏浦东门店模式', async () => (await browser.evaluate(
    (sel, label) => document.querySelector<HTMLElement>(sel)?.innerText.trim() === label, storeButton, pudong.label,
  )));
}

interface NetworkEvent {
  id?: number;
  error?: unknown;
  method?: string;
  params?: {
    requestId: string;
    request?: { url: string; method: string; postData?: string };
    response?: { status: number };
  };
}

export class NetworkLog {
  private readonly calls: Call[] = [];
  private readonly byId = new Map<string, Call>();

  private constructor(private readonly browser: CdpBrowser, private readonly socket: WebSocket) {
    socket.addEventListener('message', ({ data }) => {
      const { method, params } = JSON.parse(String(data)) as NetworkEvent;
      if (!params) return;
      const { requestId: id, request, response } = params;
      if (method === 'Network.requestWillBeSent' && request) {
        const url = new URL(request.url);
        const match = url.pathname.match(/^\/api\/v1\/(?:contracts\/[^/]+\/(checkout-preview|checkout|exchange|tenant)|contracts\/(register-tenant)|finance\/bills\/(room-arrears)|auth\/(work-context)|finance\/(bills)|housings\/(next-code))$/);
        const update = request.method === 'PATCH' && /^\/api\/v1\/finance\/bills\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(url.pathname);
        const endpoint = url.pathname === '/api/v1/contracts' ? 'contract-list'
          : update ? 'bill-update' : match?.slice(1).find(Boolean) as Endpoint | undefined;
        if (!endpoint) return;
        const call = {
          id, endpoint,
          method: request.method, path: url.pathname, query: url.searchParams,
          body: endpoint !== 'register-tenant' && request.postData ? JSON.parse(request.postData) as unknown : null,
        };
        this.calls.push(call);
        this.byId.set(id, call);
      }
      const call = this.byId.get(id);
      if (call && method === 'Network.responseReceived' && response) call.status = response.status;
      if (call && method === 'Network.loadingFinished') call.finished = true;
    });
  }

  static async attach(browser: CdpBrowser) {
    // 独立只读 CDP 监听连接；沿用 CdpBrowser 的 Chrome 与页面，不改共享测试工具。
    const [port] = readFileSync(join(browser.getUserDataDir(), 'DevToolsActivePort'), 'utf8').trim().split('\n');
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((res) =>
      res.json() as Promise<{ type: string; webSocketDebuggerUrl: string }[]>,
    );
    const page = targets.find(({ type }) => type === 'page');
    if (!page) throw new Error('Network：未找到 Chrome 页面');
    const socket = new WebSocket(page.webSocketDebuggerUrl);
    const log = new NetworkLog(browser, socket);
    try {
      await waitFor('连接 Chrome Network', () => socket.readyState === WebSocket.OPEN);
      let enabled = false;
      socket.addEventListener('message', ({ data }) => {
        const event = JSON.parse(String(data)) as NetworkEvent;
        if (event.id === 1 && !event.error) enabled = true;
      });
      socket.send(JSON.stringify({ id: 1, method: 'Network.enable' }));
      await waitFor('启用 Chrome Network', () => enabled);
      return log;
    } catch (error) {
      socket.close();
      throw error;
    }
  }

  close() {
    this.socket.close();
  }

  mark() {
    return this.calls.length;
  }

  async waitForHouseCodes(from: number) {
    const requests = await waitFor('登记弹窗的自动取号全部完成', () => {
      const calls = this.calls.slice(from).filter(call => call.endpoint === 'next-code' && call.method === 'GET');
      return calls.length > 0 && calls.every(call => call.finished) ? calls : undefined;
    });
    for (const call of requests) expect(call.status, '房源自动取号 HTTP').toBe(200);
  }

  submissionsSince(from: number) {
    return this.calls.slice(from).filter(({ endpoint }) => endpoint === 'checkout').map(({ path }) => path);
  }

  next(from: number, endpoint: Endpoint, step: string, matches: RequestMatch, deadline?: number) {
    return waitFor(`${step} Network ${endpoint}`, () => findFinishedCall(this.calls, from, endpoint, matches), deadline);
  }

  async envelope<T>(call: Call): Promise<{ data: T; meta: { requestId: string }; error?: { code: string; message: string } }> {
    const result = await this.browser.send<{ body: string; base64Encoded: boolean }>('Network.getResponseBody', { requestId: call.id });
    const text = result.base64Encoded ? Buffer.from(result.body, 'base64').toString('utf8') : result.body;
    return JSON.parse(text);
  }

  async data<T>(call: Call): Promise<T> {
    return (await this.envelope<T>(call)).data;
  }
}

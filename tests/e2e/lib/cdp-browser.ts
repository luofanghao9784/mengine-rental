import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CHROME_EXECUTABLE_PATH, SEED_ACCOUNTS, SEED_PASSWORD, WEB_BASE_URL } from './env.js';

export interface ConsoleErrorEntry {
  source: string;
  text: string;
}

export interface PageErrorEntry {
  text: string;
  description?: string;
}

export interface HttpErrorEntry {
  url: string;
  status: number;
  statusText: string;
  method?: string;
}

interface PendingCommand {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
}

export class CdpBrowser {
  private readonly proc: ChildProcess;
  private readonly userDataDir: string;
  private readonly ws: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<number, PendingCommand>();
  private readonly consoleErrors: ConsoleErrorEntry[] = [];
  private readonly pageErrors: PageErrorEntry[] = [];
  private readonly httpErrors: HttpErrorEntry[] = [];
  private readonly requestMethodById = new Map<string, string>();
  private closed = false;

  /** Self-reference so callers can use either `browser.*` or `browser.page.*`. */
  public readonly page: CdpBrowser;

  private constructor(proc: ChildProcess, userDataDir: string, ws: WebSocket) {
    this.proc = proc;
    this.userDataDir = userDataDir;
    this.ws = ws;
    this.page = this;

    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data)) as {
        id?: number;
        result?: unknown;
        error?: { code: number; message: string };
        method?: string;
        params?: Record<string, any>;
      };

      if (typeof msg.id === 'number') {
        const pending = this.pending.get(msg.id);
        if (!pending) return;
        this.pending.delete(msg.id);
        if (msg.error) {
          pending.reject(new Error(`CDP error ${msg.error.code}: ${msg.error.message}`));
        } else {
          pending.resolve(msg.result);
        }
        return;
      }

      if (msg.method === 'Runtime.consoleAPICalled' && msg.params) {
        if (msg.params['type'] === 'error') {
          const args = Array.isArray(msg.params['args']) ? msg.params['args'] : [];
          const text = args
            .map((a: Record<string, any>) => a['value'] ?? a['description'] ?? JSON.stringify(a))
            .join(' ');
          this.consoleErrors.push({ source: 'console.error', text });
        }
      } else if (msg.method === 'Log.entryAdded' && msg.params?.['entry']) {
        const entry = msg.params['entry'] as Record<string, any>;
        if (entry['level'] === 'error' && entry['source'] !== 'network') {
          this.consoleErrors.push({
            source: String(entry['source'] ?? 'log'),
            text: String(entry['text'] ?? ''),
          });
        }
      } else if (msg.method === 'Runtime.exceptionThrown' && msg.params?.['exceptionDetails']) {
        const details = msg.params['exceptionDetails'] as Record<string, any>;
        const exception = details['exception'] as Record<string, any> | undefined;
        this.pageErrors.push({
          text: String(details['text'] ?? 'Uncaught exception'),
          description: exception?.['description'] ? String(exception['description']) : undefined,
        });
      } else if (msg.method === 'Network.requestWillBeSent' && msg.params) {
        const reqId = String(msg.params['requestId'] ?? '');
        const req = msg.params['request'] as Record<string, any> | undefined;
        if (reqId && req?.['method']) {
          this.requestMethodById.set(reqId, String(req['method']));
        }
      } else if (msg.method === 'Network.responseReceived' && msg.params?.['response']) {
        const resp = msg.params['response'] as Record<string, any>;
        const status = Number(resp['status'] ?? 0);
        if (status >= 400) {
          const reqId = String(msg.params['requestId'] ?? '');
          this.httpErrors.push({
            url: String(resp['url'] ?? ''),
            status,
            statusText: String(resp['statusText'] ?? ''),
            method: this.requestMethodById.get(reqId),
          });
        }
      }
    });
  }

  static async launch(options?: { executablePath?: string; timeoutMs?: number }): Promise<CdpBrowser> {
    const executablePath = options?.executablePath ?? CHROME_EXECUTABLE_PATH;
    const timeoutMs = options?.timeoutMs ?? 15000;
    const userDataDir = mkdtempSync(path.join(os.tmpdir(), `mengine-e2e-chrome-${randomUUID().slice(0, 8)}-`));

    const args = [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--remote-allow-origins=*',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--disable-background-networking',
      '--disable-extensions',
      '--no-sandbox',
      '--window-size=1440,900',
      'about:blank',
    ];

    const proc = spawn(executablePath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });

    let stderrBuf = '';
    const wsEndpoint = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for Chrome DevTools endpoint. stderr:\n${stderrBuf}`));
      }, timeoutMs);

      const onData = (chunk: Buffer) => {
        stderrBuf += chunk.toString('utf8');
        const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match?.[1]) {
          clearTimeout(timer);
          proc.stderr?.off('data', onData);
          resolve(match[1]);
        }
      };

      proc.stderr?.on('data', onData);
      proc.once('exit', (code, signal) => {
        clearTimeout(timer);
        reject(new Error(`Chrome exited prematurely (code=${code}, signal=${signal}). stderr:\n${stderrBuf}`));
      });
    }).catch((err) => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      rmSync(userDataDir, { recursive: true, force: true });
      throw err;
    });

    const parsedWs = new URL(wsEndpoint);
    const httpBase = `http://${parsedWs.hostname}:${parsedWs.port}`;

    let pageWsUrl: string | null = null;
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      try {
        const listRes = await fetch(`${httpBase}/json/list`);
        if (listRes.ok) {
          const targets = (await listRes.json()) as Array<{ type: string; webSocketDebuggerUrl?: string }>;
          const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
          if (pageTarget?.webSocketDebuggerUrl) {
            pageWsUrl = pageTarget.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 100));
    }

    if (!pageWsUrl) {
      const newRes = await fetch(`${httpBase}/json/new?about:blank`, { method: 'PUT' });
      const target = (await newRes.json()) as { webSocketDebuggerUrl?: string };
      pageWsUrl = target.webSocketDebuggerUrl ?? null;
    }

    if (!pageWsUrl) {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      rmSync(userDataDir, { recursive: true, force: true });
      throw new Error('Failed to obtain CDP page target WebSocket URL.');
    }

    const ws = await new Promise<WebSocket>((resolve, reject) => {
      const socket = new WebSocket(pageWsUrl!);
      const timer = setTimeout(() => {
        reject(new Error(`Timed out connecting to CDP WebSocket ${pageWsUrl}`));
      }, 10000);
      socket.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(socket);
      });
      socket.addEventListener('error', (ev) => {
        clearTimeout(timer);
        reject(new Error(`CDP WebSocket error: ${String((ev as ErrorEvent).message ?? 'unknown')}`));
      });
    });

    const browser = new CdpBrowser(proc, userDataDir, ws);
    await browser.send('Page.enable');
    await browser.send('Runtime.enable');
    await browser.send('DOM.enable');
    await browser.send('Network.enable');
    await browser.send('Log.enable');
    return browser;
  }

  getUserDataDir(): string {
    return this.userDataDir;
  }

  async send<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (this.closed) {
      throw new Error(`Cannot send CDP command "${method}": browser is closed.`);
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP command "${method}" timed out`));
      }, 20000);
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val as T);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async goto(url: string, waitUntilTimeoutMs = 15000): Promise<void> {
    await this.send('Page.navigate', { url });
    const deadline = Date.now() + waitUntilTimeoutMs;
    while (Date.now() < deadline) {
      const state = await this.evaluate<string>('document.readyState');
      if (state === 'complete' || state === 'interactive') {
        // Give Next.js client hydration a brief tick
        await new Promise((r) => setTimeout(r, 150));
        return;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Timed out waiting for navigation to ${url}`);
  }

  async evaluate<T = unknown>(fnOrExpr: string | ((...args: any[]) => T), ...args: unknown[]): Promise<T> {
    const expression =
      typeof fnOrExpr === 'function'
        ? `(${fnOrExpr.toString()})(${args.map((a) => JSON.stringify(a)).join(', ')})`
        : fnOrExpr;

    const result = await this.send<{
      result?: { type: string; value?: T; description?: string };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    }>('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });

    if (result.exceptionDetails) {
      const desc = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? 'Evaluation error';
      throw new Error(`Runtime.evaluate failed: ${desc}`);
    }
    return result.result?.value as T;
  }

  async waitForSelector(selector: string, timeoutMs = 15000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = await this.evaluate((sel: string) => {
        const el = document.querySelector(sel);
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden' && (rect.width > 0 || rect.height > 0);
      }, selector);
      if (found) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Timed out waiting for visible selector: ${selector}`);
  }

  async waitForText(text: string, timeoutMs = 15000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = await this.evaluate((target: string) => {
        return (document.body?.innerText ?? '').includes(target);
      }, text);
      if (found) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Timed out waiting for text on page: "${text}"`);
  }

  async fillInput(selector: string, value: string): Promise<void> {
    await this.waitForSelector(selector);
    await this.evaluate(
      (sel: string, val: string) => {
        const el = document.querySelector(sel) as HTMLInputElement | HTMLTextAreaElement | null;
        if (!el) throw new Error(`Element not found: ${sel}`);
        el.focus();
        const proto =
          el instanceof HTMLTextAreaElement
            ? window.HTMLTextAreaElement.prototype
            : window.HTMLInputElement.prototype;
        const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
        if (descriptor?.set) {
          descriptor.set.call(el, val);
        } else {
          el.value = val;
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      },
      selector,
      value,
    );
  }

  fill(selector: string, value: string): Promise<void> {
    return this.fillInput(selector, value);
  }

  async click(selector: string): Promise<void> {
    await this.waitForSelector(selector);
    const point = await this.evaluate((sel: string) => {
      const el = document.querySelector(sel) as HTMLElement | null;
      if (!el) throw new Error(`Element not found: ${sel}`);
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const rect = el.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const top = document.elementFromPoint(x, y);
      // Next.js dev indicator (`nextjs-portal`) sits over the collapsed sidebar toggle.
      // A coordinate click lands on the portal; the control's own click still runs the handler.
      if (top && top !== el && !el.contains(top)) {
        el.click();
        return null;
      }
      return { x, y };
    }, selector);
    if (!point) return;

    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: point.x,
      y: point.y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
      pointerType: 'mouse',
    });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: point.x,
      y: point.y,
      button: 'left',
      buttons: 0,
      clickCount: 1,
      pointerType: 'mouse',
    });
  }

  async selectMwOption(ariaLabel: string, optionText: string): Promise<void> {
    const triggerSelector = `button[role="combobox"][aria-label="${ariaLabel}"]`;
    await this.click(triggerSelector);

    const deadline = Date.now() + 8000;
    let clicked = false;
    while (Date.now() < deadline) {
      const point = await this.evaluate((targetText: string) => {
        const options = Array.from(document.querySelectorAll('div[role="listbox"] button[role="option"]')) as HTMLElement[];
        const exact = options.find((o) => (o.textContent ?? '').trim() === targetText);
        const partial = options.find((o) => (o.textContent ?? '').trim().includes(targetText));
        const match = exact ?? partial;
        if (!match) return null;
        match.scrollIntoView({ block: 'nearest' });
        const rect = match.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      }, optionText);

      if (point) {
        await this.send('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x: point.x,
          y: point.y,
          button: 'left',
          clickCount: 1,
        });
        await this.send('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x: point.x,
          y: point.y,
          button: 'left',
          clickCount: 1,
        });
        clicked = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }

    if (!clicked) {
      throw new Error(`Timed out selecting MwSelect("${ariaLabel}") option "${optionText}"`);
    }
  }

  async loginWebUi(
    account: string = SEED_ACCOUNTS.adminAlpha.account,
    password: string = SEED_PASSWORD,
  ): Promise<void> {
    await this.goto(`${WEB_BASE_URL}/login`);
    await this.waitForSelector('input[placeholder="请输入用户名或手机号"]');
    await this.fillInput('input[placeholder="请输入用户名或手机号"]', account);
    await this.fillInput('input[placeholder="请输入登录密码"]', password);
    await this.click('button[type="submit"].mw-btn-primary');

    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const authState = await this.evaluate(() => ({
        pathname: window.location.pathname,
        accessToken: window.localStorage.getItem('mengine_access_token'),
        refreshToken: window.localStorage.getItem('mengine_refresh_token'),
      }));
      if (authState.pathname !== '/login' && authState.accessToken && authState.refreshToken) {
        return;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error('Timed out waiting for Web UI login redirect and localStorage tokens');
  }

  getConsoleErrors(): ConsoleErrorEntry[] {
    return [...this.consoleErrors];
  }

  getPageErrors(): PageErrorEntry[] {
    return [...this.pageErrors];
  }

  getHttp5xxErrors(): HttpErrorEntry[] {
    return this.httpErrors.filter((e) => e.status >= 500);
  }

  getHttpErrors(minStatus = 400): HttpErrorEntry[] {
    return this.httpErrors.filter((e) => e.status >= minStatus);
  }

  clearErrors(): void {
    this.consoleErrors.length = 0;
    this.pageErrors.length = 0;
    this.httpErrors.length = 0;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;

    for (const [id, pending] of this.pending.entries()) {
      pending.reject(new Error('Browser closed'));
      this.pending.delete(id);
    }

    try {
      this.ws.close();
    } catch {
      // ignore
    }

    const pid = this.proc.pid;
    const signalGroup = (signal: NodeJS.Signals) => {
      if (!pid) return;
      try {
        process.kill(-pid, signal);
      } catch {
        try {
          this.proc.kill(signal);
        } catch {
          // process already exited
        }
      }
    };

    await new Promise<void>((resolve) => {
      if (this.proc.exitCode !== null || this.proc.signalCode) {
        resolve();
        return;
      }
      let settled = false;
      const finish = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      this.proc.once('exit', finish);
      signalGroup('SIGTERM');
      setTimeout(() => {
        signalGroup('SIGKILL');
        finish();
      }, 2000);
    });

    // Chrome helper processes can recreate profile files while the parent is exiting.
    let removed = false;
    let lastError: unknown;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try {
        rmSync(this.userDataDir, { recursive: true, force: true });
        removed = true;
        break;
      } catch (err) {
        lastError = err;
        await new Promise((r) => setTimeout(r, 150));
      }
    }
    if (!removed && lastError) {
      throw lastError;
    }
  }
}

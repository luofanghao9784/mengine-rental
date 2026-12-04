// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { selectMwOption } from './browser.js';

vi.mock('../e2e/lib/env.js', () => ({ DEMO_IDS: {}, WEB_BASE_URL: 'https://example.invalid' }));
vi.mock('node:timers/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:timers/promises')>();
  const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  return { ...actual, default: { ...actual, setTimeout: delay }, setTimeout: delay };
});

const triggerText = '测试-勿用-电子合同';
const optionText = '测试-勿用-纸质合同';
const optionValue = '测试-勿用-paper';
const triggerSelector = 'button[data-test-select]';

const browser = {
  async evaluate<T>(fn: string | ((...args: never[]) => T), ...args: unknown[]): Promise<T> {
    const expression = typeof fn === 'string' ? fn : `(${fn})(${args.map((arg) => JSON.stringify(arg)).join(', ')})`;
    return window.eval(expression) as T;
  },
};

beforeEach(() => {
  vi.useFakeTimers();
  // jsdom 不计算布局；为测试节点提供与浏览器同样可读取的文字和非空矩形。
  Object.defineProperty(HTMLElement.prototype, 'innerText', {
    configurable: true,
    get(this: HTMLElement) { return this.textContent; },
  });
  const rect = new DOMRect(0, 0, 100, 30);
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue(Object.assign([rect], {
    item: (index: number) => index === 0 ? rect : null,
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function mountSelect(commitDelay = 0) {
  document.body.innerHTML = `<form>
    <button type="button" data-test-select role="combobox" aria-expanded="false" aria-controls=":listbox:">${triggerText}</button>
  </form>`;
  const button = document.querySelector<HTMLButtonElement>(triggerSelector)!;
  const clickTrigger = vi.spyOn(button, 'click');
  const clickedOption = vi.fn();
  let listbox: HTMLElement | undefined;

  function closeMenu() {
    listbox?.remove();
    listbox = undefined;
    button.setAttribute('aria-expanded', 'false');
  }

  function openMenu() {
    button.setAttribute('aria-expanded', 'true');
    listbox = document.createElement('div');
    listbox.id = ':listbox:';
    listbox.setAttribute('role', 'listbox');
    listbox.innerHTML = `<button role="option" data-value="${optionValue}">${optionText}</button>`;
    document.body.append(listbox);
    const option = listbox.querySelector<HTMLButtonElement>('button')!;
    const commit = () => {
      button.textContent = option.innerText;
      closeMenu();
    };
    option.addEventListener('click', () => {
      clickedOption();
      if (commitDelay) setTimeout(commit, commitDelay);
      else commit();
    });
    return option;
  }

  button.addEventListener('click', () => {
    if (listbox) closeMenu();
    else openMenu();
  });
  return { button, clickTrigger, clickedOption, closeMenu, openMenu };
}

it('菜单首次打开即被滚动收起，重新打开后按精确文本选中', async () => {
  const { button, clickTrigger, closeMenu } = mountSelect();
  window.addEventListener('scroll', closeMenu, { once: true });
  button.addEventListener('click', () => window.dispatchEvent(new Event('scroll')), { once: true });

  await Promise.all([
    expect(selectMwOption(browser, 'form', { text: triggerText }, { text: optionText })).resolves.toBe(optionText),
    vi.advanceTimersByTimeAsync(8_000),
  ]);
  expect(clickTrigger).toHaveBeenCalledTimes(2);
  expect(button.innerText).toBe(optionText);
});

it('菜单已经打开，不再点触发按钮，只在其关联菜单里按 data-value 选中', async () => {
  const { button, clickTrigger, openMenu } = mountSelect();
  openMenu();
  const otherMenu = document.createElement('div');
  otherMenu.setAttribute('role', 'listbox');
  otherMenu.innerHTML = `<button role="option" data-value="${optionValue}">测试-勿用-另一菜单</button>`;
  document.body.prepend(otherMenu);
  const otherClick = vi.spyOn(otherMenu.querySelector('button')!, 'click');

  await Promise.all([
    expect(selectMwOption(browser, 'form', { selector: triggerSelector }, { value: optionValue })).resolves.toBe(optionText),
    vi.advanceTimersByTimeAsync(8_000),
  ]);
  expect(clickTrigger).not.toHaveBeenCalled();
  expect(otherClick).not.toHaveBeenCalled();
  expect(button.innerText).toBe(optionText);
});

it('触发按钮暂时 disabled，恢复后才打开并选中', async () => {
  const { button, clickTrigger } = mountSelect();
  button.disabled = true;
  setTimeout(() => { button.disabled = false; }, 75);
  const selection = selectMwOption(browser, 'form', { text: triggerText }, { text: optionText });

  await vi.advanceTimersByTimeAsync(50);
  expect(clickTrigger).not.toHaveBeenCalled();
  await Promise.all([expect(selection).resolves.toBe(optionText), vi.advanceTimersByTimeAsync(8_000)]);
  expect(clickTrigger).toHaveBeenCalledTimes(1);
  expect(button.innerText).toBe(optionText);
});

it('始终没有可见的精确匹配，原 8 秒到期时抛带步骤名的错误', async () => {
  const { clickTrigger, openMenu } = mountSelect();
  const hidden = openMenu();
  hidden.style.visibility = 'hidden';
  const partial = hidden.cloneNode(true) as HTMLButtonElement;
  partial.style.visibility = 'visible';
  partial.textContent = `${optionText}模板`;
  hidden.after(partial);
  const selection = selectMwOption(browser, 'form', { text: triggerText }, { text: optionText });
  const settled = vi.fn();
  void selection.then(settled, settled);

  await Promise.all([
    expect(selection).rejects.toThrow(`选择下拉：form → ${triggerText} → ${optionText}：期望目标出现，实际未出现`),
    (async () => {
      await vi.advanceTimersByTimeAsync(7_999);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
    })(),
  ]);
  expect(settled).toHaveBeenCalledTimes(1);
  expect(clickTrigger).not.toHaveBeenCalled();
});

it('已点击选项，等触发文字更新或菜单关闭才返回，并且不重复点击', async () => {
  const { button, clickTrigger, clickedOption } = mountSelect(120);
  const selection = selectMwOption(browser, 'form', { text: triggerText }, { text: optionText });
  const settled = vi.fn();
  void selection.then(settled, settled);

  await vi.advanceTimersByTimeAsync(100);
  expect(clickedOption).toHaveBeenCalledTimes(1);
  expect(settled).not.toHaveBeenCalled();
  await Promise.all([expect(selection).resolves.toBe(optionText), vi.advanceTimersByTimeAsync(100)]);
  expect(clickedOption).toHaveBeenCalledTimes(1);
  expect(clickTrigger).toHaveBeenCalledTimes(1);
  expect(button.innerText).toBe(optionText);
});

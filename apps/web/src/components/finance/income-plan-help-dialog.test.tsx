// @vitest-environment jsdom

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IncomePlanHelpDialog } from './income-plan-help-dialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('IncomePlanHelpDialog 功能说明', () => {
  let host: HTMLDivElement;
  let root: Root;
  const onClose = vi.fn();

  beforeEach(() => {
    onClose.mockReset();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('正文与 5.3 已采原文逐段一致，按钮为关闭', async () => {
    await act(async () => {
      root.render(<IncomePlanHelpDialog open onClose={onClose} />);
    });
    const paragraphs = Array.from(host.querySelectorAll('p')).map((p) => p.textContent);
    expect(paragraphs).toEqual([
      '公寓运营中，除了常规的收支房租押金外，还有其他一些费用是需要按时收入或支付的，比如说“宽带费”“物业费”“暖气费”“装修款”等，这些费用都要财务人员按年或按月准时去交，一旦忘记，就有可能产生一定的损失和麻烦。我们把这个称之为“其他应收应支计划”。',
      '在本板块添加了你需要计划支出的费用后，会有以下好处：',
      '1. 系统会像应收应支账单一样自动生成统计报表，便于财务人员随时知道每个月要付哪些钱，付给谁。',
      '2. 领导能一眼就看到每个月要支出多少钱，收入多少钱，便于做好资金规划。',
      '3. 领导还能对员工做好的计划进行审核，未通过的计划不会出现在统计报表中。',
      '4. 直接统计报表中点击生成流水，做账便捷，而且不会有多付、漏付风险。',
    ]);
    const closeButton = Array.from(host.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === '关闭',
    );
    expect(closeButton?.textContent?.trim()).toBe('关闭');
    await act(async () => {
      closeButton?.click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

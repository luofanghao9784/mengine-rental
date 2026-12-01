// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiRequest } from '@/lib/api';
import { PreferenceSettingsModal } from './preference-settings-modal';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const queryClientMock = {
  invalidateQueries: async () => undefined,
};

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => queryClientMock,
  useQuery: () => ({ data: [] as Array<{ ruleKey: string; effectiveValue: Record<string, unknown> }> }),
}));

vi.mock('@/lib/api', () => ({
  apiRequest: vi.fn(),
}));

const VALIDATION_TEXT = '请勾选产生逾期费的费用类型(房租/其他费/挂账)';
const EXPLAIN_TEXT =
  '如果选择了否，那么原有逾期费用按原有规则不变，新产生的逾期费用按新规则计算。如果选择了是，并且改动了原有规则的话，系统会按新规则重新计算逾期费用且减免费用会全部清零（例：原有逾期费用为5000元，修改后的逾期费用为3000元，原有减免费用1000元会被清零）请您谨慎操作！';

function buttonByText(host: ParentNode, text: string): HTMLButtonElement {
  const found = Array.from(host.querySelectorAll('button')).find((el) => el.textContent?.trim() === text);
  if (!(found instanceof HTMLButtonElement)) throw new Error(`找不到按钮：${text}`);
  return found;
}

function elementByExactText(host: ParentNode, text: string): HTMLElement {
  const found = Array.from(host.querySelectorAll<HTMLElement>('*')).find(
    (el) => el.children.length === 0 && el.textContent?.trim() === text,
  );
  if (!found) throw new Error(`找不到精确文本：${text}`);
  return found;
}

function elementsByExactText(host: ParentNode, text: string): HTMLElement[] {
  return Array.from(host.querySelectorAll<HTMLElement>('*')).filter(
    (el) => el.children.length === 0 && el.textContent?.trim() === text,
  );
}

function comboboxByLabel(host: ParentNode, label: string): HTMLElement {
  const found = host.querySelector(`[role="combobox"][aria-label="${label}"]`);
  if (!(found instanceof HTMLElement)) throw new Error(`找不到下拉：${label}`);
  return found;
}

function inputByTestId<T extends HTMLElement>(host: ParentNode, id: string): T {
  const found = host.querySelector(`[data-testid="${id}"]`);
  if (!(found instanceof HTMLElement)) throw new Error(`找不到控件：${id}`);
  return found as T;
}

describe('偏好设置 - 逾期费设置（D24）', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    vi.mocked(apiRequest).mockReset();
    vi.mocked(apiRequest).mockResolvedValue({ success: true, data: {}, meta: { requestId: 't', timestamp: '' } });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    document.body.innerHTML = '';
  });

  async function renderAndOpenBillSettings() {
    await act(async () => {
      root.render(<PreferenceSettingsModal open companyId="11111111-1111-4111-8111-111111111111" onClose={() => undefined} />);
    });
    await act(async () => {
      buttonByText(host, '账单设置').click();
    });
  }

  it('默认关闭，关闭时只有开关，没有其它字段', async () => {
    await renderAndOpenBillSettings();
    const section = inputByTestId<HTMLElement>(host, 'overdue-fee-settings');
    expect(elementByExactText(section, '逾期费设置').tagName).toBe('H5');
    expect(elementByExactText(section, '设置后第二天生效').tagName).toBe('SPAN');
    expect(elementByExactText(section, '启用应收账单逾期费').tagName).toBe('SPAN');
    const toggle = inputByTestId<HTMLInputElement>(host, 'overdue-enabled');
    expect(toggle.checked).toBe(false);
    expect(host.querySelector('[data-testid="overdue-fee-fields"]')).toBeNull();
    expect(elementsByExactText(section, '已收部分')).toEqual([]);
  });

  it('打开后字段顺序与默认值符合采集原文，未勾费用类型保存时提示原文且不写库', async () => {
    await renderAndOpenBillSettings();
    await act(async () => {
      inputByTestId<HTMLInputElement>(host, 'overdue-enabled').click();
    });

    const fields = inputByTestId<HTMLElement>(host, 'overdue-fee-fields');
    expect(inputByTestId<HTMLInputElement>(host, 'overdue-received-part').checked).toBe(true);
    expect(comboboxByLabel(host, '已收部分账期口径').textContent).toBe('账期');
    expect(elementByExactText(fields, '不再产生逾期费').tagName).toBe('SPAN');
    expect(inputByTestId<HTMLInputElement>(host, 'overdue-mode-unified').checked).toBe(true);
    expect(inputByTestId<HTMLInputElement>(host, 'overdue-mode-separate').checked).toBe(false);
    expect(inputByTestId<HTMLInputElement>(host, 'overdue-type-RENT').checked).toBe(false);
    expect(inputByTestId<HTMLInputElement>(host, 'overdue-type-OTHER_FEE').checked).toBe(false);
    expect(inputByTestId<HTMLInputElement>(host, 'overdue-type-ON_ACCOUNT').checked).toBe(false);
    expect(comboboxByLabel(host, '逾期费起算时间').textContent).toBe('请选择');
    expect(inputByTestId<HTMLInputElement>(host, 'overdue-unified-block-days').value).toBe('');
    expect(inputByTestId<HTMLInputElement>(host, 'overdue-unified-block-basis-OUTSTANDING').checked).toBe(false);
    expect(inputByTestId<HTMLInputElement>(host, 'overdue-unified-block-basis-RECEIVABLE').checked).toBe(false);
    expect(inputByTestId<HTMLInputElement>(host, 'overdue-unified-block-basis-MONTHLY_RENT').checked).toBe(false);
    expect(comboboxByLabel(host, '对应账期').textContent).toBe('最近未收账期');
    expect(comboboxByLabel(host, '押金口径').textContent).toBe('不含押金');
    expect(inputByTestId<HTMLInputElement>(host, 'overdue-recalc-yes').checked).toBe(true);
    const explain = inputByTestId<HTMLElement>(host, 'overdue-fee-explain');
    expect(explain.firstElementChild?.textContent).toBe('功能说明：');
    expect(explain.lastChild?.textContent).toBe(EXPLAIN_TEXT);
    expect(elementsByExactText(fields, '上限')).toEqual([]);

    await act(async () => {
      buttonByText(host, '保存').click();
    });

    expect(apiRequest).not.toHaveBeenCalled();
    const prompt = inputByTestId<HTMLElement>(host, 'overdue-validation-prompt');
    const promptTitle = prompt.querySelector('h4');
    expect(promptTitle).toBeInstanceOf(HTMLHeadingElement);
    expect(promptTitle?.textContent).toBe('系统提示');
    const promptBody = prompt.querySelector('p');
    expect(promptBody).toBeInstanceOf(HTMLParagraphElement);
    expect(promptBody?.textContent).toBe(VALIDATION_TEXT);
  });

  it('按账单类型单独设置：房租块多「按当月租金」，其他费与挂账没有', async () => {
    await renderAndOpenBillSettings();
    await act(async () => {
      inputByTestId<HTMLInputElement>(host, 'overdue-enabled').click();
    });
    await act(async () => {
      inputByTestId<HTMLInputElement>(host, 'overdue-mode-separate').click();
    });

    expect(host.querySelector('[data-testid="overdue-unified"]')).toBeNull();
    const rent = inputByTestId<HTMLElement>(host, 'overdue-separate-rent');
    const otherFee = inputByTestId<HTMLElement>(host, 'overdue-separate-other-fee');
    const onAccount = inputByTestId<HTMLElement>(host, 'overdue-separate-on-account');
    expect(elementByExactText(rent, '房租').tagName).toBe('DIV');
    expect(elementByExactText(rent, '按账单待收金额').tagName).toBe('SPAN');
    expect(elementByExactText(rent, '按账单应收金额').tagName).toBe('SPAN');
    expect(elementByExactText(rent, '按当月租金').tagName).toBe('SPAN');
    expect(elementByExactText(otherFee, '其他费').tagName).toBe('DIV');
    expect(elementsByExactText(otherFee, '按当月租金')).toEqual([]);
    expect(elementByExactText(onAccount, '挂账').tagName).toBe('DIV');
    expect(elementsByExactText(onAccount, '按当月租金')).toEqual([]);
    const monthlyRentRadio = inputByTestId<HTMLInputElement>(host, 'overdue-separate-rent-basis-MONTHLY_RENT');
    expect(monthlyRentRadio).toBeInstanceOf(HTMLInputElement);
    expect(monthlyRentRadio.type).toBe('radio');
    expect(monthlyRentRadio.checked).toBe(false);
    expect(host.querySelector('[data-testid="overdue-separate-other-fee-basis-MONTHLY_RENT"]')).toBeNull();
    expect(host.querySelector('[data-testid="overdue-separate-on-account-basis-MONTHLY_RENT"]')).toBeNull();
    expect(inputByTestId<HTMLInputElement>(host, 'overdue-recalc-yes').checked).toBe(true);
  });

  it('未保存的更改在刷新后不生效', async () => {
    await renderAndOpenBillSettings();
    await act(async () => {
      inputByTestId<HTMLInputElement>(host, 'overdue-enabled').click();
    });
    expect(inputByTestId<HTMLInputElement>(host, 'overdue-enabled').checked).toBe(true);

    await act(async () => {
      root.unmount();
    });
    host.remove();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await renderAndOpenBillSettings();

    expect(inputByTestId<HTMLInputElement>(host, 'overdue-enabled').checked).toBe(false);
    expect(host.querySelector('[data-testid="overdue-fee-fields"]')).toBeNull();
  });

  it('左侧 14 项按原文顺序展示，且没有自拟「轻托设置」', async () => {
    await act(async () => {
      root.render(<PreferenceSettingsModal open companyId="11111111-1111-4111-8111-111111111111" onClose={() => undefined} />);
    });
    const expected = [
      '编号设置',
      '默认设置',
      '账单设置',
      '定价/定金模式',
      '租赁期限设置',
      '退房设置',
      '智能设备',
      '身份实名认证',
      '短信设置',
      '水电管理设置',
      '必填项设置',
      '交割单设置',
      '核心字段设置',
      '操作记录',
    ];
    const sidebarButtons = Array.from(host.querySelectorAll('button'))
      .map((button) => button.textContent?.trim())
      .filter((text): text is string => Boolean(text) && expected.includes(text));
    expect(sidebarButtons).toEqual(expected);
    expect(host.textContent?.includes('轻托设置')).toBe(false);
    expect(host.textContent?.includes('轻托管代收代付默认平台管理费率')).toBe(false);
  });

  it('勾选费用类型后可保存，逾期费配置按原文落库', async () => {
    await renderAndOpenBillSettings();
    await act(async () => {
      inputByTestId<HTMLInputElement>(host, 'overdue-enabled').click();
    });
    await act(async () => {
      inputByTestId<HTMLInputElement>(host, 'overdue-type-RENT').click();
    });
    await act(async () => {
      buttonByText(host, '保存').click();
    });

    expect(apiRequest).toHaveBeenCalledTimes(1);
    const [url, options] = vi.mocked(apiRequest).mock.calls[0] as [
      string,
      { method: string; body: { rulePayload: { overdueFee: Record<string, unknown> } } },
    ];
    expect(url).toBe('/api/v1/rules/COMPANY/11111111-1111-4111-8111-111111111111');
    expect(options.method).toBe('PUT');
    const overdue = options.body.rulePayload.overdueFee;
    expect(overdue.enabled).toBe(true);
    expect(overdue.mode).toBe('UNIFIED');
    expect(overdue.feeTypes).toEqual(['RENT']);
    expect(overdue.recalcExisting).toBe('YES');
    expect(overdue.receivedPart).toBe(true);
    expect(overdue.receivedPartPeriod).toBe('ACCOUNT_PERIOD');
    expect(overdue.accountPeriod).toBe('LATEST_UNPAID');
    expect(overdue.depositScope).toBe('EXCLUDE_DEPOSIT');
  });
});
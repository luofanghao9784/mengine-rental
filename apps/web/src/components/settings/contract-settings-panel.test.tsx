// @vitest-environment jsdom

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContractSettingsPanel } from './contract-settings-panel';
import { TEMPLATE_MEDIUM_TABS } from './contract-template-table';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());
const hasPermission = vi.hoisted(() => vi.fn(() => true));

vi.mock('@/lib/api', () => ({
  apiRequest,
}));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    hasPermission,
    profile: { companyId: 'company-a', isSuperManager: true },
  }),
}));

const DIRTY_HTML = '<p onclick="alert(1)">承租人 {{counterpartyName}}</p><script>alert(1)</script><img src="https://evil.example/a.png">';

function buttonByText(scope: ParentNode, name: string): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.trim() === name) as HTMLButtonElement | undefined;
}

function templatePaths(): string[] {
  return apiRequest.mock.calls.map((call) => String(call[0])).filter((path) => path.startsWith('/api/v1/contract-templates'));
}

async function settle() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function renderPanel() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => {
    root.render(
      <QueryClientProvider client={client}>
        <ContractSettingsPanel />
      </QueryClientProvider>,
    );
  });
  return { container, root };
}

describe('合同设置面板', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
    apiRequest.mockReset();
    hasPermission.mockReset();
    hasPermission.mockReturnValue(true);
  });

  it('三个顶栏、三个模板子栏、按钮原文，定金子栏和待采集筛选不发列表请求', async () => {
    apiRequest.mockImplementation(async (path: string) => {
      if (String(path).startsWith('/api/v1/contract-templates')) {
        return {
          data: [{
            id: 'tpl-1',
            templateName: '测试-勿用 标准模板',
            categoryLabel: '电子合同',
            applicableStoreLabel: '全部',
            houseTypeCode: null,
            contractKind: 'STANDARD',
            contractKindLabel: '标准',
            legalSubjectName: '示例公司A',
            businessType: 'WHOLE',
            rentType: 'TENANT_RECEIVABLE',
            contractType: 'STANDARD_ELECTRONIC',
            trustType: null,
            templateContentHtml: DIRTY_HTML,
            stampPersonOnly: false,
            stampConfig: { personMemberIds: [] },
            isActive: true,
          }],
        };
      }
      return { data: [] };
    });
    ({ container, root } = renderPanel());
    await settle();
    expect(container!.textContent).toContain('模板设置');
    expect(container!.textContent).toContain('公司主体/表单设置');
    expect(container!.textContent).toContain('电子合同使用记录');
    for (const tab of TEMPLATE_MEDIUM_TABS) {
      expect(container!.textContent).toContain(tab.label);
    }
    expect(buttonByText(container!, '+ 新增标准合同')).toBeInstanceOf(HTMLButtonElement);
    expect(buttonByText(container!, '+ 新增非标准合同')).toBeInstanceOf(HTMLButtonElement);
    for (const label of ['合同类别', '业务类型', '合同种类']) {
      const select = container!.querySelector(`select[aria-label="${label}"]`) as HTMLSelectElement;
      expect(select.options.length).toBe(1);
      expect(select.options[0]?.textContent).toBe('待采集');
    }
    expect(templatePaths()).toEqual(['/api/v1/contract-templates?templateMedium=ELECTRONIC']);

    const callsBeforeDeposit = apiRequest.mock.calls.length;
    await act(async () => {
      buttonByText(container!, '电子定金模板')?.click();
    });
    await settle();
    expect(container!.textContent).toContain('电子定金模板待采集');
    expect(apiRequest.mock.calls.length).toBe(callsBeforeDeposit);
    expect(templatePaths().some((path) => path.includes('DEPOSIT'))).toBe(false);

    await act(async () => {
      buttonByText(container!, '电子合同模板')?.click();
    });
    await settle();
    await act(async () => {
      buttonByText(container!, '预览')?.click();
    });
    const preview = container!.querySelector('[data-testid="template-preview"]');
    expect(preview?.innerHTML).toContain('{{counterpartyName}}');
    expect(preview?.innerHTML.includes('<script')).toBe(false);
    expect(preview?.innerHTML.includes('https://')).toBe(false);
    expect(preview?.innerHTML.includes('onclick')).toBe(false);
    expect(preview?.textContent).not.toContain('测试-勿用 真实租客');

    await act(async () => {
      buttonByText(container!, '更多')?.click();
    });
    const callsBeforeEsign = apiRequest.mock.calls.length;
    await act(async () => {
      buttonByText(container!, '电子签（未接入）')?.click();
    });
    expect(container!.textContent).toContain('电子签未接入');
    expect(apiRequest.mock.calls.length).toBe(callsBeforeEsign);

    await act(async () => {
      buttonByText(container!, '+ 新增标准合同')?.click();
    });
    expect(container!.textContent).toContain('新增表单字段待采集');
    const nameInput = container!.querySelector('input') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(nameInput, '测试-勿用 新模板');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const form = container!.querySelector('form') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await settle();
    const post = apiRequest.mock.calls.find((call) => call[0] === '/api/v1/contract-templates' && call[1]?.method === 'POST');
    expect(post?.[1]?.body).toEqual({
      templateName: '测试-勿用 新模板',
      businessType: 'WHOLE',
      rentType: 'TENANT_RECEIVABLE',
      contractType: 'STANDARD_ELECTRONIC',
      contractKind: 'STANDARD',
    });
  });

  it('公司主体和电子合同使用记录只读占位，没有数据时为空态', async () => {
    apiRequest.mockImplementation(async (path: string) => {
      if (String(path).startsWith('/api/v1/legal-subjects')) {
        return { data: [{ id: 'sub-1', subjectName: '示例公司A', legalPersonName: '测试-勿用 张三', creditCodeEncrypted: 'cipher' }] };
      }
      if (String(path).startsWith('/api/v1/tenant/quotas')) {
        return { data: [{ id: 'q-1', quotaType: 'ELECTRONIC_CONTRACT', totalPurchased: 10, usedAmount: 2 }] };
      }
      return { data: [] };
    });
    ({ container, root } = renderPanel());
    await settle();
    await act(async () => {
      buttonByText(container!, '公司主体/表单设置')?.click();
    });
    await settle();
    expect(container!.textContent).toContain('公司主体 / 表单设置待采集');
    expect(container!.textContent).toContain('示例公司A');
    expect(container!.textContent).toContain('测试-勿用 张三');
    expect(container!.textContent?.includes('cipher')).toBe(false);
    await act(async () => {
      buttonByText(container!, '电子合同使用记录')?.click();
    });
    await settle();
    expect(container!.textContent).toContain('电子合同使用记录待采集');
    expect(container!.textContent).toContain('电子合同签署份数');
    expect(container!.textContent).toContain('已用 2');
  });

  it('盖章设置和停用失败时在当前弹层显示错误', async () => {
    const denied = '模板适用范围超出当前工作范围，不能修改';
    apiRequest.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (init?.method === 'PUT' || init?.method === 'PATCH') {
        throw new Error(denied);
      }
      if (String(path).startsWith('/api/v1/contract-templates')) {
        return {
          data: [{
            id: 'tpl-1',
            templateName: '测试-勿用 标准模板',
            categoryLabel: '电子合同',
            applicableStoreLabel: '全部',
            houseTypeCode: null,
            contractKind: 'STANDARD',
            contractKindLabel: '标准',
            legalSubjectName: '示例公司A',
            businessType: 'WHOLE',
            rentType: 'TENANT_RECEIVABLE',
            contractType: 'STANDARD_ELECTRONIC',
            trustType: null,
            templateContentHtml: '<p>承租人</p>',
            stampPersonOnly: false,
            stampConfig: { personMemberIds: [] },
            isActive: true,
          }],
        };
      }
      return { data: [] };
    });
    ({ container, root } = renderPanel());
    await settle();
    await act(async () => {
      buttonByText(container!, '盖章设置')?.click();
    });
    await act(async () => {
      buttonByText(container!, '保存')?.click();
    });
    await settle();
    expect(container!.textContent).toContain(denied);
    await act(async () => {
      buttonByText(container!, '关闭')?.click();
    });
    await act(async () => {
      buttonByText(container!, '更多')?.click();
    });
    await act(async () => {
      buttonByText(container!, '停用')?.click();
    });
    await settle();
    const menu = Array.from(container!.querySelectorAll('div')).find((node) => node.textContent?.includes('停用') && node.textContent?.includes(denied));
    expect(menu?.textContent).toContain(denied);
    expect(apiRequest.mock.calls.some((call) => call[1]?.method === 'PUT')).toBe(true);
    expect(apiRequest.mock.calls.some((call) => call[1]?.method === 'PATCH' && call[1]?.body?.isActive === false)).toBe(true);
  });

  it('切换显示已停用后能再启用模板', async () => {
    let active = true;
    const listed: string[] = [];
    apiRequest.mockImplementation(async (path: string, init?: { method?: string; body?: { isActive?: boolean } }) => {
      if (init?.method === 'PATCH' && typeof init.body?.isActive === 'boolean') {
        active = init.body.isActive;
        return { data: { id: 'tpl-1' } };
      }
      if (String(path).startsWith('/api/v1/contract-templates')) {
        listed.push(String(path));
        return {
          data: [{
            id: 'tpl-1',
            templateName: '测试-勿用 标准模板',
            categoryLabel: '电子合同',
            applicableStoreLabel: '全部',
            houseTypeCode: null,
            contractKind: 'STANDARD',
            contractKindLabel: '标准',
            legalSubjectName: '示例公司A',
            businessType: 'WHOLE',
            rentType: 'TENANT_RECEIVABLE',
            contractType: 'STANDARD_ELECTRONIC',
            trustType: null,
            templateContentHtml: '<p>承租人</p>',
            stampPersonOnly: false,
            stampConfig: { personMemberIds: [] },
            isActive: active,
          }],
        };
      }
      return { data: [] };
    });
    ({ container, root } = renderPanel());
    await settle();
    expect(container!.textContent).not.toContain('（已停用）');
    const show = buttonByText(container!, '显示已停用');
    expect(show?.getAttribute('aria-pressed')).toBe('false');
    await act(async () => {
      show?.click();
    });
    await settle();
    expect(buttonByText(container!, '显示已停用')?.getAttribute('aria-pressed')).toBe('true');
    expect(listed).toContain('/api/v1/contract-templates?templateMedium=ELECTRONIC&includeInactive=true');

    await act(async () => {
      buttonByText(container!, '更多')?.click();
    });
    await act(async () => {
      buttonByText(container!, '停用')?.click();
    });
    await settle();
    expect(active).toBe(false);
    const disableCall = apiRequest.mock.calls.find((call) => call[1]?.method === 'PATCH' && call[1]?.body?.isActive === false);
    expect(disableCall?.[0]).toBe('/api/v1/contract-templates/tpl-1');
    expect(container!.textContent).toContain('（已停用）');

    await act(async () => {
      buttonByText(container!, '更多')?.click();
    });
    const enableButton = buttonByText(container!, '启用');
    expect(enableButton).toBeInstanceOf(HTMLButtonElement);
    await act(async () => {
      enableButton?.click();
    });
    await settle();
    expect(active).toBe(true);
    const enableCall = apiRequest.mock.calls.find((call) => call[1]?.method === 'PATCH' && call[1]?.body?.isActive === true);
    expect(enableCall?.[0]).toBe('/api/v1/contract-templates/tpl-1');
    expect(container!.textContent).not.toContain('（已停用）');
  });
});

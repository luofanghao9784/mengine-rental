// @vitest-environment jsdom

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContractSettingsPanel, currentMonthRange } from './contract-settings-panel';
import {
  CONTRACT_TEMPLATE_WARM_TIP,
  ELECTRONIC_TEMPLATE_COLUMNS,
  PAPER_TEMPLATE_COLUMNS,
  TEMPLATE_MEDIUM_TABS,
} from './contract-template-table';
import {
  DEPOSIT_TEMPLATE_BODY_HEAD,
  DEPOSIT_TEMPLATE_BODY_TAIL,
  DEPOSIT_TEMPLATE_COLUMNS,
  DEPOSIT_TEMPLATE_FUNCTION_NOTE,
  DEPOSIT_TEMPLATE_VARIABLES,
} from './deposit-template-table';
import { TEMPLATE_PREVIEW_TITLE, TEMPLATE_PREVIEW_TOOLBAR } from './contract-template-preview-dialog';
import {
  TEMPLATE_STAMP_DIALOG_TITLE,
  TEMPLATE_STAMP_HINT,
  TEMPLATE_STAMP_ITEMS,
} from './stamp-setting-dialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());
const hasPermission = vi.hoisted(() => vi.fn(() => true));
const auth = vi.hoisted(() => ({ isSuperManager: true }));
const filingSettingPath = '/api/v1/tenant/settings/housing-filing';

vi.mock('@/lib/api', () => ({
  apiRequest,
}));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    hasPermission,
    profile: { companyId: 'company-a', isSuperManager: auth.isSuperManager },
    sessionEpoch: 17,
    switchingCompany: false,
  }),
}));

const ELECTRONIC_TEMPLATE = {
  id: 'tpl-1',
  templateName: '测试-勿用 电子合同模板',
  categoryLabel: '电子合同',
  applicableStoreLabel: '测试-勿用 店面',
  houseTypeCode: '简装房',
  contractKind: 'STANDARD',
  contractKindLabel: '标准',
  legalSubjectName: '测试-勿用 签约主体',
  businessType: 'WHOLE',
  rentType: 'TENANT_RECEIVABLE',
  contractType: 'STANDARD_ELECTRONIC',
  trustType: 1,
  templateContentHtml: '<p>不应展示的模板正文</p>',
  stampPersonOnly: false,
  stampConfig: { personMemberIds: [] },
  isActive: true,
};

const SUBJECT = {
  id: 'sub-1',
  subjectName: '测试-勿用 公司主体',
  legalPersonName: '测试-勿用 法人',
  creditCodeEncrypted: 'cipher-should-not-render',
};

const STORES = [
  { id: 'store-1', storeName: '测试-勿用 一店' },
  { id: 'store-2', storeName: '测试-勿用 二店' },
];

const CHANNELS = [{
  id: 'channel-1',
  legalSubjectId: 'sub-1',
  legalSubject: { subjectName: '测试-勿用 签约主体' },
  applicableStoreIds: ['store-1'],
  isActive: true,
}];

const QUOTA = { id: 'q-1', quotaType: 'ELECTRONIC_CONTRACT', totalPurchased: 10, usedAmount: 2 };

function mockApi() {
  apiRequest.mockImplementation(async (path: string) => {
    const target = String(path);
    if (target.startsWith('/api/v1/contract-templates')) {
      if (target.includes('templateMedium=ELECTRONIC')) return { data: [ELECTRONIC_TEMPLATE] };
      return { data: [] };
    }
    if (target.startsWith('/api/v1/legal-subjects')) return { data: [SUBJECT] };
    if (target === '/api/v1/auth/work-context/stores') return { data: STORES };
    if (target.startsWith('/api/v1/contract-channels')) return { data: CHANNELS };
    if (target.startsWith('/api/v1/tenant/quotas')) return { data: [QUOTA] };
    return { data: [] };
  });
}

function buttonByText(scope: ParentNode, name: string): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.trim() === name) as HTMLButtonElement | undefined;
}

function optionTexts(scope: ParentNode, label: string): string[] {
  const select = scope.querySelector(`select[aria-label="${label}"]`) as HTMLSelectElement | null;
  return select ? Array.from(select.options).map((option) => option.textContent ?? '') : [];
}

function writeCalls(): Array<[string, { method?: string } | undefined]> {
  return apiRequest.mock.calls.filter((call) => Boolean((call[1] as { method?: string } | undefined)?.method)) as Array<[string, { method?: string } | undefined]>;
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
    auth.isSuperManager = true;
  });

  it('普通岗位即使可管理规则也没有住建备案开关，不请求设置接口', async () => {
    mockApi();
    auth.isSuperManager = false;
    ({ container, root } = renderPanel());
    await settle();
    expect(container.querySelector('[aria-label="住建备案设置"]')).toBeNull();
    expect(apiRequest.mock.calls.filter(([target]) => target === filingSettingPath)).toEqual([]);
  });

  it('管理员开关写入失败时不可重发，核对最新状态后才可继续操作', async () => {
    let persisted = false;
    apiRequest.mockImplementation(async (target, options) => {
      if (target !== filingSettingPath) return { data: [] };
      if (options?.method === 'PUT') {
        persisted = true;
        throw new Error('测试：服务端响应未到达');
      }
      return { data: { enabled: persisted } };
    });
    ({ container, root } = renderPanel());
    await settle();
    const control = container.querySelector('[aria-label="住建备案设置"]');
    if (!control) throw new Error('管理员设置入口未渲染');
    const click = (name: string) => {
      const button = buttonByText(control, name);
      if (!button) throw new Error(`设置按钮不存在：${name}`);
      act(() => button.click());
    };
    const requests = () => apiRequest.mock.calls.filter(([target]) => target === filingSettingPath);
    expect(control.querySelector('[role="status"]')?.textContent).toBe('已停用');
    click('启用住建备案');
    await settle();
    expect(buttonByText(control, '启用住建备案')?.disabled).toBe(true);
    click('启用住建备案');
    await settle();
    expect(requests()).toEqual([
      [filingSettingPath, { sessionEpoch: 17 }],
      [filingSettingPath, { method: 'PUT', body: { enabled: true }, sessionEpoch: 17 }],
    ]);
    click('核对开关状态');
    await settle();
    expect(requests().slice(2)).toEqual([[filingSettingPath, { sessionEpoch: 17 }]]);
    expect(control.querySelector('[role="status"]')?.textContent).toBe('已启用');
    expect(buttonByText(control, '停用住建备案')?.disabled).toBe(false);
  });

  it('页头、新增功能气泡、电子合同模板筛选/列/提示与预览盖章形态', async () => {
    mockApi();
    ({ container, root } = renderPanel());
    await settle();

    const tabTexts = Array.from(container!.querySelectorAll('button'))
      .map((button) => button.textContent?.trim())
      .filter((text) => text === '模板设置' || text === '公司主体/表单设置' || text === '电子合同使用记录');
    expect(tabTexts).toEqual(['模板设置', '公司主体/表单设置', '电子合同使用记录']);
    expect(TEMPLATE_MEDIUM_TABS.map((tab) => tab.label)).toEqual(['电子合同模板', '纸质合同模板', '电子定金模板']);

    expect(container!.querySelector('[data-testid="contract-new-feature-text"]')?.textContent).toBe(
      '新增功能 合同模版已支持独立设置签约主体功能',
    );
    act(() => {
      (container!.querySelector('button[aria-label="关闭新增功能提示"]') as HTMLButtonElement).click();
    });
    expect(container!.querySelector('[data-testid="contract-new-feature-tip"]')).toBeNull();

    expect(container!.querySelector('[data-testid="electronic-quota-notice"]')?.textContent).toBe(
      '三方电子合同数量剩余0份 立即充值>',
    );

    expect(optionTexts(container!, '合同类别')).toEqual(['请选择', '租客', '房东']);
    expect(optionTexts(container!, '业务类型')).toEqual(['请选择', '集中', '整租', '合租', '通用']);
    expect(optionTexts(container!, '合同种类')).toEqual(['请选择', '租赁合同', '非租赁合同']);
    const nameInput = container!.querySelector('input[aria-label="模板名称"]') as HTMLInputElement;
    expect(nameInput.placeholder).toBe('模板名称');

    expect(buttonByText(container!, '新增标准合同')).toBeInstanceOf(HTMLButtonElement);
    expect(buttonByText(container!, '新增非标准合同')).toBeInstanceOf(HTMLButtonElement);
    expect(buttonByText(container!, '+ 新增标准合同')).toBeUndefined();

    const headers = Array.from(container!.querySelectorAll('table thead th')).map((cell) => cell.textContent?.trim());
    expect(headers).toEqual([...ELECTRONIC_TEMPLATE_COLUMNS]);
    const rowCells = Array.from(container!.querySelectorAll('[data-testid="contract-template-table"] tbody tr:first-child td'))
      .map((cell) => cell.textContent?.trim());
    expect(rowCells.slice(0, 8)).toEqual([
      '租客',
      '测试-勿用 电子合同模板',
      '测试-勿用 店面',
      '简装房',
      '待核',
      '测试-勿用 签约主体',
      '整租',
      '待核',
    ]);
    expect(container!.textContent?.includes('不应展示的模板正文')).toBe(false);

    expect(container!.querySelector('[data-testid="contract-warm-tip"]')?.textContent).toBe(CONTRACT_TEMPLATE_WARM_TIP);

    act(() => {
      buttonByText(container!, '预览')?.click();
    });
    const previewDialog = container!.querySelector('[role="dialog"]');
    expect(previewDialog?.getAttribute('aria-label')).toBe(TEMPLATE_PREVIEW_TITLE);
    expect(TEMPLATE_PREVIEW_TITLE).toBe(
      '预览合同（默认取最新一套房源进行信息植入，进行预览，暂无房源则不读取信息）',
    );
    const toolbarTexts = Array.from(container!.querySelectorAll('[role="toolbar"] button')).map((button) => button.textContent?.trim());
    expect(toolbarTexts).toEqual([...TEMPLATE_PREVIEW_TOOLBAR]);
    expect(container!.querySelector('[data-testid="template-preview-empty"]')?.textContent).toBe('合同 PDF 文件待核，暂无可预览内容');
    act(() => {
      (container!.querySelector('button[aria-label="关闭模板预览"]') as HTMLButtonElement).click();
    });
    expect(container!.querySelector('[role="dialog"]')).toBeNull();

    act(() => {
      buttonByText(container!, '盖章设置')?.click();
    });
    const stampDialog = container!.querySelector('[role="dialog"]');
    expect(stampDialog?.getAttribute('aria-label')).toBe(TEMPLATE_STAMP_DIALOG_TITLE);
    expect(container!.querySelector('[data-testid="stamp-panel-title"]')?.textContent).toBe('盖章设置');
    expect(container!.querySelector('[data-testid="stamp-panel-hint"]')?.textContent).toBe(TEMPLATE_STAMP_HINT);
    expect(TEMPLATE_STAMP_ITEMS).toEqual(['租客签字/印章', '公寓方印章']);
    const stampItemTexts = Array.from(stampDialog!.querySelectorAll('[draggable="true"]')).map((item) => item.textContent?.trim());
    expect(stampItemTexts).toEqual(['租客签字/印章', '公寓方印章']);
    act(() => {
      buttonByText(stampDialog!, '确认')?.click();
    });
    expect(container!.querySelector('[data-testid="contract-notice"]')?.textContent).toBe('盖章设置未接入，未保存印章位置');
    act(() => {
      (container!.querySelector('button[aria-label="关闭盖章设置"]') as HTMLButtonElement).click();
    });

    act(() => {
      buttonByText(container!, '修改')?.click();
    });
    const modifyDialog = container!.querySelector('[role="dialog"]');
    expect(modifyDialog?.getAttribute('aria-label')).toBe('修改');
    expect(modifyDialog?.querySelector('[data-testid="placeholder-body"]')?.textContent).toBe('修改合同模板表单待采集');
    act(() => {
      buttonByText(container!, '关闭')?.click();
    });

    act(() => {
      buttonByText(container!, '更多')?.click();
    });
    const moreDialog = container!.querySelector('[role="dialog"]');
    expect(moreDialog?.getAttribute('aria-label')).toBe('更多');
    expect(moreDialog?.querySelector('[data-testid="placeholder-body"]')?.textContent).toBe('更多操作待采集');
    act(() => {
      buttonByText(container!, '关闭')?.click();
    });

    act(() => {
      buttonByText(container!, '新增标准合同')?.click();
    });
    const createDialog = container!.querySelector('[role="dialog"]');
    expect(createDialog?.getAttribute('aria-label')).toBe('新增标准合同');
    expect(createDialog?.querySelector('[data-testid="placeholder-body"]')?.textContent).toBe('新增表单字段待采集');
    expect(createDialog?.querySelector('form')).toBeNull();
    act(() => {
      buttonByText(container!, '关闭')?.click();
    });

    expect(writeCalls()).toEqual([]);
  });

  it('纸质合同模板与电子定金模板按 F3 铺列、按钮和原文', async () => {
    mockApi();
    ({ container, root } = renderPanel());
    await settle();

    act(() => {
      buttonByText(container!, '纸质合同模板')?.click();
    });
    await settle();
    let headers = Array.from(container!.querySelectorAll('table thead th')).map((cell) => cell.textContent?.trim());
    expect(headers).toEqual([...PAPER_TEMPLATE_COLUMNS]);
    expect(container!.querySelector('[data-testid="contract-template-table"] tbody td')?.textContent?.trim()).toBe('暂无数据');
    expect(container!.textContent?.includes('暂无合同模板')).toBe(false);
    expect(optionTexts(container!, '合同类别')).toEqual(['请选择', '租客', '房东']);
    expect(optionTexts(container!, '业务类型')).toEqual(['请选择', '集中', '整租', '合租', '通用']);
    expect(buttonByText(container!, '新增标准合同')).toBeInstanceOf(HTMLButtonElement);
    expect(buttonByText(container!, '查看示例图')).toBeInstanceOf(HTMLButtonElement);
    expect(container!.querySelector('[data-testid="contract-warm-tip"]')?.textContent).toBe(CONTRACT_TEMPLATE_WARM_TIP);
    act(() => {
      buttonByText(container!, '查看示例图')?.click();
    });
    expect(container!.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('查看示例图');
    expect(container!.querySelector('[data-testid="placeholder-body"]')?.textContent).toBe('查看示例图待采集');
    act(() => {
      buttonByText(container!, '关闭')?.click();
    });

    act(() => {
      buttonByText(container!, '电子定金模板')?.click();
    });
    await settle();
    headers = Array.from(container!.querySelectorAll('table thead th')).map((cell) => cell.textContent?.trim());
    expect(headers).toEqual([...DEPOSIT_TEMPLATE_COLUMNS]);
    expect(container!.querySelector('[data-testid="deposit-template-table"] tbody td')?.textContent?.trim()).toBe('暂无数据');
    expect(optionTexts(container!, '业务类型')).toEqual(['请选择', '集中', '整租', '合租', '通用']);
    expect(optionTexts(container!, '收条类型')).toEqual(['请选择', '定金收条']);
    expect(buttonByText(container!, '新增模板')).toBeInstanceOf(HTMLButtonElement);
    expect(buttonByText(container!, '查看示例图')).toBeInstanceOf(HTMLButtonElement);

    const variableTexts = Array.from(container!.querySelectorAll('[data-testid="deposit-template-variables"] span')).map((span) => span.textContent);
    expect(variableTexts).toEqual([...DEPOSIT_TEMPLATE_VARIABLES]);
    expect(container!.querySelector('[data-testid="deposit-body-head"]')?.textContent).toBe(DEPOSIT_TEMPLATE_BODY_HEAD);
    expect(container!.querySelector('[data-testid="deposit-body-tail"]')?.textContent).toBe(DEPOSIT_TEMPLATE_BODY_TAIL);
    expect(container!.querySelector('[data-testid="deposit-function-note"]')?.textContent).toBe(DEPOSIT_TEMPLATE_FUNCTION_NOTE);
    expect(apiRequest.mock.calls.some((call) => String(call[0]).includes('templateMedium=DEPOSIT'))).toBe(false);

    act(() => {
      buttonByText(container!, '新增模板')?.click();
    });
    expect(container!.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('新增模板');
    expect(container!.querySelector('[data-testid="placeholder-body"]')?.textContent).toBe('新增模板表单待采集');
    act(() => {
      buttonByText(container!, '关闭')?.click();
    });
    expect(writeCalls()).toEqual([]);
  });

  it('公司主体卡片与表单主体关联子 tab、筛选、列和按钮', async () => {
    mockApi();
    ({ container, root } = renderPanel());
    await settle();
    act(() => {
      buttonByText(container!, '公司主体/表单设置')?.click();
    });
    await settle();

    expect(buttonByText(container!, '公司主体设置')).toBeInstanceOf(HTMLButtonElement);
    expect(buttonByText(container!, '表单主体关联')).toBeInstanceOf(HTMLButtonElement);
    expect(container!.querySelector('[data-testid="company-subject-auth"]')?.textContent).toBe('已授权');
    expect(container!.querySelector('[data-testid="company-subject-verified"]')?.textContent).toBe('企业认证');
    expect(container!.querySelector('[data-testid="company-subject-name"]')?.textContent).toBe('测试-勿用 公司主体');
    expect(container!.querySelector('[data-testid="company-subject-expiry"]')?.textContent).toBe('授权到期日：待核');
    expect(container!.querySelector('[data-testid="company-subject-legal-person"]')?.textContent).toBe('企业法人：测试-勿用 法人');
    expect(container!.querySelector('[data-testid="company-subject-credit-code"]')?.textContent).toBe('统一社会信用代码：已加密');
    expect(container!.querySelector('[data-testid="company-subject-ca-note"]')?.textContent).toBe('由"e签宝"提供法律认证');
    expect(container!.textContent?.includes('cipher-should-not-render')).toBe(false);
    expect(buttonByText(container!, '添加新的认证主体')).toBeInstanceOf(HTMLButtonElement);

    act(() => {
      buttonByText(container!, '表单主体关联')?.click();
    });
    await settle();
    expect(optionTexts(container!, '主体:')).toEqual(['请选择', '测试-勿用 公司主体']);
    expect(optionTexts(container!, '店面:')).toEqual(['请选择', '测试-勿用 一店', '测试-勿用 二店']);
    expect(optionTexts(container!, '是否设置主体:')).toEqual(['请选择', '已设置主体', '未设置主体']);
    expect(buttonByText(container!, '批量操作')).toBeInstanceOf(HTMLButtonElement);
    expect(buttonByText(container!, '预览')).toBeInstanceOf(HTMLButtonElement);
    const headers = Array.from(container!.querySelectorAll('table thead th')).map((cell) => cell.textContent?.trim());
    expect(headers).toEqual(['店面', '电子合同', '电子交割单', '定金收条', '退房单/结算单', '电子票据', '费用清单']);
    const formRowCells = Array.from(container!.querySelectorAll('table tbody tr:first-child td')).map((cell) => cell.textContent?.trim());
    expect(formRowCells).toEqual([
      '测试-勿用 一店',
      '测试-勿用 签约主体印章',
      '未设置主体',
      '未设置主体',
      '未设置主体',
      '未设置主体',
      '未设置主体',
    ]);

    act(() => {
      buttonByText(container!, '批量操作')?.click();
    });
    expect(container!.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('批量操作');
    expect(container!.querySelector('[data-testid="placeholder-body"]')?.textContent).toBe('批量操作待采集');
    act(() => {
      buttonByText(container!, '关闭')?.click();
    });
    expect(writeCalls()).toEqual([]);
  });

  it('电子合同使用记录筛选（含展开）、列与空态', async () => {
    mockApi();
    ({ container, root } = renderPanel());
    await settle();
    act(() => {
      buttonByText(container!, '电子合同使用记录')?.click();
    });
    await settle();

    expect(container!.querySelector('[data-testid="usage-quota-line"]')?.textContent).toBe('电子合同签署份数：已用 2 / 总量 10');
    expect(optionTexts(container!, '店面')).toEqual(['请选择', '测试-勿用 一店', '测试-勿用 二店']);
    expect(optionTexts(container!, '业务类型')).toEqual(['请选择', '集中', '整租', '合租', '通用']);
    expect(optionTexts(container!, '合同类型')).toEqual(['请选择', '租客', '房东']);
    const range = currentMonthRange();
    expect((container!.querySelector('input[aria-label="生成日期开始"]') as HTMLInputElement).value).toBe(range.start);
    expect((container!.querySelector('input[aria-label="生成日期结束"]') as HTMLInputElement).value).toBe(range.end);
    expect(buttonByText(container!, '搜索')).toBeInstanceOf(HTMLButtonElement);
    const expandButton = buttonByText(container!, '展开/收起');
    expect(expandButton?.getAttribute('aria-expanded')).toBe('false');
    expect(container!.querySelector('[data-testid="usage-expanded-filters"]')).toBeNull();

    act(() => {
      expandButton?.click();
    });
    expect(expandButton?.getAttribute('aria-expanded')).toBe('true');
    expect(optionTexts(container!, '合同性质')).toEqual(['请选择', '新签合同', '续签合同']);
    expect(optionTexts(container!, '合同状态')).toEqual(['请选择', '正常', '删除']);
    const operator = container!.querySelector('input[aria-label="操作人"]') as HTMLInputElement;
    expect(operator.placeholder).toBe('请输入');

    const headers = Array.from(container!.querySelectorAll('table thead th')).map((cell) => cell.textContent?.trim());
    expect(headers).toEqual([
      '店面',
      '生成日期',
      '操作人',
      '业务类型',
      '合同类型',
      '合同提供方',
      '房源编号',
      '物业地址 门牌号 房间号',
      '客户姓名',
      '合同性质',
      '合同开始',
      '合同到期',
      '合同状态',
      '操作',
    ]);
    expect(container!.querySelector('table tbody td')?.textContent?.trim()).toBe('暂无数据');
    expect(container!.querySelector('[data-testid="usage-pending-note"]')?.textContent).toBe(
      '电子合同使用记录接口待采集，电子签未接入；当前只铺筛选与原文字段，不展示生产数据。',
    );
    act(() => {
      buttonByText(container!, '搜索')?.click();
    });
    expect(container!.querySelector('[data-testid="contract-notice"]')?.textContent).toBe('电子合同使用记录接口待采集');
    expect(writeCalls()).toEqual([]);
  });

  it('无管理权限时管理按钮不出现，预览仍可用', async () => {
    hasPermission.mockReturnValue(false);
    mockApi();
    ({ container, root } = renderPanel());
    await settle();

    expect(buttonByText(container!, '新增标准合同')).toBeUndefined();
    expect(buttonByText(container!, '新增非标准合同')).toBeUndefined();
    expect(buttonByText(container!, '预览')).toBeInstanceOf(HTMLButtonElement);
    expect(buttonByText(container!, '修改')).toBeUndefined();
    expect(buttonByText(container!, '盖章设置')).toBeUndefined();
    expect(buttonByText(container!, '更多')).toBeUndefined();

    act(() => {
      buttonByText(container!, '公司主体/表单设置')?.click();
    });
    await settle();
    expect(buttonByText(container!, '添加新的认证主体')).toBeUndefined();
    act(() => {
      buttonByText(container!, '表单主体关联')?.click();
    });
    await settle();
    expect(buttonByText(container!, '批量操作')).toBeUndefined();
    expect(buttonByText(container!, '预览')).toBeInstanceOf(HTMLButtonElement);
  });
});

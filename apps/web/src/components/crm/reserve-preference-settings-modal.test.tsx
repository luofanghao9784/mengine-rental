// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RESERVE_HOUSING_AUDIT_EXPLAIN,
  RESERVE_HOUSING_PREFERENCE_SECTIONS,
  RESERVE_HOUSING_PRIVATE_PROTECT_EXPLAIN,
  RESERVE_HOUSING_SHARE_PRIVACY_EXPLAIN,
  RESERVE_HOUSING_SHARE_PRIVACY_TITLE,
} from './reserve-housing-columns';
import { ReserveHousingPreferenceModal } from './reserve-preference-settings-modal';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', () => ({ apiRequest }));

const PROTECT_RULES = {
  privateProtectDays: 15,
  autoReleasePublicDays: 30,
  maxPrivateCustomersPerStaff: 50,
  reserveHousingRequireAudit: false,
  preventDuplicatePhone: true,
};

function buttonByText(scope: ParentNode, text: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.trim() === text);
  if (!found) throw new Error(`找不到按钮：${text}`);
  return found as HTMLButtonElement;
}

async function settle(times = 4) {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

describe('储备房源偏好设置：四块原文与分享隐私联动', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;
  const onClose = vi.fn();
  const onSaved = vi.fn();
  const onError = vi.fn();

  beforeEach(() => {
    apiRequest.mockReset();
    apiRequest.mockResolvedValue({ data: PROTECT_RULES });
    onClose.mockReset();
    onSaved.mockReset();
    onError.mockReset();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(
        <ReserveHousingPreferenceModal
          open
          protectRules={PROTECT_RULES}
          onClose={onClose}
          onSaved={onSaved}
          onError={onError}
        />,
      );
    });
  });

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
  });

  it('左侧四块与底部关闭 / 保存按原文', () => {
    expect(RESERVE_HOUSING_PREFERENCE_SECTIONS.map((s) => s.label)).toEqual([
      '审核设置',
      '私盘保护',
      '分享隐私',
      '其他设置',
    ]);
    for (const section of RESERVE_HOUSING_PREFERENCE_SECTIONS) {
      expect(container!.textContent).toContain(section.label);
    }
    expect(buttonByText(container!, '关闭').textContent).toBe('关闭');
    expect(buttonByText(container!, '保存').textContent).toBe('保存');
  });

  it('审核设置：开关、审批人链接与功能说明原文，审批人表单标待采集', async () => {
    expect(container!.textContent).toContain('拿房审核设置');
    expect(container!.textContent).toContain('开启拿房审核');
    expect(container!.textContent).toContain(RESERVE_HOUSING_AUDIT_EXPLAIN);
    await act(async () => {
      buttonByText(container!, '【点此设置审批人】').click();
    });
    await settle(1);
    expect(container!.querySelector('[data-testid="audit-link-pending"]')?.textContent).toContain('待采集');
  });

  it('私盘保护：开关与功能说明原文', async () => {
    await act(async () => {
      buttonByText(container!, '私盘保护').click();
    });
    await settle(1);
    expect(container!.textContent).toContain('私盘保护设置');
    expect(container!.textContent).toContain('开启私盘保护');
    expect(container!.textContent).toContain(RESERVE_HOUSING_PRIVATE_PROTECT_EXPLAIN);
  });

  it('分享隐私：标题原文，取消座栋/单元时门牌号跟随取消', async () => {
    await act(async () => {
      buttonByText(container!, '分享隐私').click();
    });
    await settle(1);
    expect(container!.textContent).toContain(RESERVE_HOUSING_SHARE_PRIVACY_TITLE);
    expect(container!.textContent).toContain(RESERVE_HOUSING_SHARE_PRIVACY_EXPLAIN);

    const door = container!.querySelector('input[aria-label="分享房源隐藏门牌号"]') as HTMLInputElement;
    const building = container!.querySelector('input[aria-label="分享房源隐藏座栋/单元"]') as HTMLInputElement;
    expect(door.checked).toBe(false);
    expect(building.checked).toBe(false);

    await act(async () => {
      building.click();
    });
    await settle(1);
    expect(building.checked).toBe(true);
    expect(door.checked).toBe(false);

    await act(async () => {
      door.click();
    });
    await settle(1);
    expect(door.checked).toBe(true);

    // 取消「座栋/单元」时，勾选中的「门牌号」必须跟随取消。
    await act(async () => {
      building.click();
    });
    await settle(1);
    expect(building.checked).toBe(false);
    expect(door.checked).toBe(false);
  });

  it('其他设置：添加跟进的附件图片 必填 / 非必填', async () => {
    await act(async () => {
      buttonByText(container!, '其他设置').click();
    });
    await settle(1);
    expect(container!.textContent).toContain('添加跟进的附件图片');
    const required = container!.querySelector('input[aria-label="添加跟进的附件图片 必填"]') as HTMLInputElement;
    const optional = container!.querySelector('input[aria-label="添加跟进的附件图片 非必填"]') as HTMLInputElement;
    await act(async () => {
      required.click();
    });
    await settle(1);
    expect(required.checked).toBe(true);
    expect(optional.checked).toBe(false);
  });

  it('保存只写入已有拿房审核开关，净开关显式标注未接入', async () => {
    const audit = container!.querySelector('input[aria-label="开启拿房审核"]') as HTMLInputElement;
    await act(async () => {
      audit.click();
    });
    await settle(1);
    await act(async () => {
      buttonByText(container!, '保存').click();
    });
    await settle(4);

    expect(apiRequest).toHaveBeenCalledTimes(1);
    const [url, opts] = apiRequest.mock.calls[0]!;
    expect(url).toBe('/api/v1/crm/protect-rules/reserve-housing-audit');
    expect(opts?.method).toBe('PUT');
    // 只提交审核键；绝不把读取时的整包规则原样回写。
    expect(opts?.body).toEqual({ reserveHousingRequireAudit: true });
    expect(onSaved).toHaveBeenCalledWith(expect.stringContaining('其余开关暂未接入'));
    expect(container!.textContent).toContain('保存只更新拿房审核开关');
  });

  it('规则刷新不重置正在编辑的拿房审核开关', async () => {
    const audit = container!.querySelector('input[aria-label="开启拿房审核"]') as HTMLInputElement;
    await act(async () => {
      audit.click();
    });
    await settle(1);
    expect(audit.checked).toBe(true);

    // 模拟 react-query 背景刷新返回仍是旧值（false），不能把用户刚打开的开关关掉。
    await act(async () => {
      root!.render(
        <ReserveHousingPreferenceModal
          open
          protectRules={{ ...PROTECT_RULES, reserveHousingRequireAudit: false }}
          onClose={onClose}
          onSaved={onSaved}
          onError={onError}
        />,
      );
    });
    await settle(1);
    const afterRefresh = container!.querySelector('input[aria-label="开启拿房审核"]') as HTMLInputElement;
    expect(afterRefresh.checked).toBe(true);
  });

  it('提交中关闭再打开，第一次请求成功不得关掉第二次草稿', async () => {
    let resolveFirst: ((value: unknown) => void) | undefined;
    apiRequest.mockReset();
    apiRequest.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFirst = resolve;
      }),
    );

    const audit = container!.querySelector('input[aria-label="开启拿房审核"]') as HTMLInputElement;
    await act(async () => {
      audit.click();
    });
    await settle(1);
    await act(async () => {
      buttonByText(container!, '保存').click();
    });
    await settle(1);
    expect(apiRequest).toHaveBeenCalledTimes(1);

    // 关闭后立刻再打开：新一次草稿默认回到关闭状态。
    await act(async () => {
      root!.render(
        <ReserveHousingPreferenceModal
          open={false}
          protectRules={PROTECT_RULES}
          onClose={onClose}
          onSaved={onSaved}
          onError={onError}
        />,
      );
    });
    await settle(1);
    await act(async () => {
      root!.render(
        <ReserveHousingPreferenceModal
          open
          protectRules={PROTECT_RULES}
          onClose={onClose}
          onSaved={onSaved}
          onError={onError}
        />,
      );
    });
    await settle(1);
    const reopened = container!.querySelector('input[aria-label="开启拿房审核"]') as HTMLInputElement;
    expect(reopened.checked).toBe(false);

    // 第一次请求现在才成功：不能把第二次打开的弹窗关掉。
    await act(async () => {
      resolveFirst?.({ data: { reserveHousingRequireAudit: true } });
    });
    await settle(4);
    expect(onClose).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(container!.textContent).toContain('拿房审核设置');
  });

  it('先开窗、后加载规则：用户未改开关时回填真实值，保存不提交未改动的审核键', async () => {
    // 先关闭一次，确保本次打开是从「规则尚未加载」的新会话开始。
    await act(async () => {
      root!.render(
        <ReserveHousingPreferenceModal
          open={false}
          protectRules={undefined}
          onClose={onClose}
          onSaved={onSaved}
          onError={onError}
        />,
      );
    });
    await settle(1);
    await act(async () => {
      root!.render(
        <ReserveHousingPreferenceModal
          open
          protectRules={undefined}
          onClose={onClose}
          onSaved={onSaved}
          onError={onError}
        />,
      );
    });
    await settle(1);
    let audit = container!.querySelector('input[aria-label="开启拿房审核"]') as HTMLInputElement;
    expect(audit.checked).toBe(false);

    // 规则后到，真实值为 true：用户没动过开关，必须回填 true。
    await act(async () => {
      root!.render(
        <ReserveHousingPreferenceModal
          open
          protectRules={{ ...PROTECT_RULES, reserveHousingRequireAudit: true }}
          onClose={onClose}
          onSaved={onSaved}
          onError={onError}
        />,
      );
    });
    await settle(2);
    audit = container!.querySelector('input[aria-label="开启拿房审核"]') as HTMLInputElement;
    expect(audit.checked).toBe(true);

    await act(async () => {
      buttonByText(container!, '保存').click();
    });
    await settle(4);
    // 初值就是 true，本次未改动审核键：省略该键，绝不再写一次。
    expect(apiRequest).not.toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalledWith(expect.stringContaining('未改动拿房审核开关'));
  });

  it('打开时为关闭、期间他人改为开启，只改其他设置保存不把审核键写回 false', async () => {
    // beforeEach 已用关闭状态打开；模拟另一位管理员在后台把审核改为开启。
    await act(async () => {
      root!.render(
        <ReserveHousingPreferenceModal
          open
          protectRules={{ ...PROTECT_RULES, reserveHousingRequireAudit: true }}
          onClose={onClose}
          onSaved={onSaved}
          onError={onError}
        />,
      );
    });
    await settle(2);

    // 用户只改其他设置，没有碰审核开关。
    await act(async () => {
      buttonByText(container!, '其他设置').click();
    });
    await settle(1);
    const optional = container!.querySelector('input[aria-label="添加跟进的附件图片 非必填"]') as HTMLInputElement;
    await act(async () => {
      optional.click();
    });
    await settle(1);
    await act(async () => {
      buttonByText(container!, '保存').click();
    });
    await settle(4);

    const auditWrites = apiRequest.mock.calls.filter(
      ([url]) => typeof url === 'string' && url.includes('/api/v1/crm/protect-rules/reserve-housing-audit'),
    );
    expect(auditWrites).toHaveLength(0);
    expect(
      apiRequest.mock.calls.some(
        ([, opts]) => (opts?.body as { reserveHousingRequireAudit?: boolean } | undefined)?.reserveHousingRequireAudit === false,
      ),
    ).toBe(false);
    expect(onSaved).toHaveBeenCalled();
  });

  it('重开时重置 saving：旧请求未完成也不会让第二份草稿一直显示保存中', async () => {
    let resolveFirst: ((value: unknown) => void) | undefined;
    apiRequest.mockReset();
    apiRequest.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFirst = resolve;
      }),
    );

    const audit = container!.querySelector('input[aria-label="开启拿房审核"]') as HTMLInputElement;
    await act(async () => {
      audit.click();
    });
    await settle(1);
    await act(async () => {
      buttonByText(container!, '保存').click();
    });
    await settle(1);
    const savingButton = container!.querySelector('button.mw-btn-primary') as HTMLButtonElement;
    expect(savingButton.textContent).toBe('保存中...');

    await act(async () => {
      root!.render(
        <ReserveHousingPreferenceModal
          open={false}
          protectRules={PROTECT_RULES}
          onClose={onClose}
          onSaved={onSaved}
          onError={onError}
        />,
      );
    });
    await settle(1);
    await act(async () => {
      root!.render(
        <ReserveHousingPreferenceModal
          open
          protectRules={PROTECT_RULES}
          onClose={onClose}
          onSaved={onSaved}
          onError={onError}
        />,
      );
    });
    await settle(1);

    const reopenedButton = container!.querySelector('button.mw-btn-primary') as HTMLButtonElement;
    expect(reopenedButton.textContent).toBe('保存');
    expect(reopenedButton.disabled).toBe(false);

    await act(async () => {
      resolveFirst?.({ data: { reserveHousingRequireAudit: true } });
    });
    await settle(4);
    // 旧请求成功也不能关掉/改写第二份草稿。
    expect(onClose).not.toHaveBeenCalled();
    expect(container!.textContent).toContain('拿房审核设置');
  });

  it('房源偏好保存中关闭后，旧成功回调不得关掉随后打开的客源草稿（关闭即换代）', async () => {
    let resolveFirst: ((value: unknown) => void) | undefined;
    apiRequest.mockReset();
    apiRequest.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFirst = resolve;
      }),
    );

    const audit = container!.querySelector('input[aria-label="开启拿房审核"]') as HTMLInputElement;
    await act(async () => {
      audit.click();
    });
    await settle(1);
    await act(async () => {
      buttonByText(container!, '保存').click();
    });
    await settle(1);
    expect(apiRequest).toHaveBeenCalledTimes(1);

    // 用户关掉房源偏好；共享开关随后会用于打开客源草稿。
    await act(async () => {
      root!.render(
        <ReserveHousingPreferenceModal
          open={false}
          protectRules={PROTECT_RULES}
          onClose={onClose}
          onSaved={onSaved}
          onError={onError}
        />,
      );
    });
    await settle(1);

    // 房源请求现在才成功：关闭已经换代，不得再调用共享开关的 onClose 关掉客源草稿。
    await act(async () => {
      resolveFirst?.({ data: { reserveHousingRequireAudit: true } });
    });
    await settle(4);
    expect(onClose).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('规则未加载时保存按钮禁用且不发起请求', async () => {
    await act(async () => {
      root!.render(
        <ReserveHousingPreferenceModal
          open
          protectRules={undefined}
          onClose={onClose}
          onSaved={onSaved}
          onError={onError}
        />,
      );
    });
    await settle(1);
    const save = buttonByText(container!, '保存');
    expect(save.disabled).toBe(true);
    await act(async () => {
      save.click();
    });
    await settle(1);
    expect(apiRequest).not.toHaveBeenCalled();
  });
});

// @vitest-environment jsdom

import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  resolveQftRentColumns,
  type QftRentColumnDef,
} from './qft-rent-columns';
import {
  createQftColumnSettingsDraft,
  QftColumnSettingsModal,
  toggleQftColumnSettingsDraftVisibility,
  type QftColumnSettingsDraft,
} from './qft-column-settings-modal';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function click(element: Element | null) {
  if (!element) throw new Error('找不到可点击元素');
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

async function clickAsync(element: Element | null) {
  if (!element) throw new Error('找不到可点击元素');
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await Promise.resolve();
  });
}

function modalButton(text: string, host: HTMLElement): HTMLButtonElement {
  const found = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent?.trim() === text,
  );
  if (!found) throw new Error(`找不到按钮：${text}`);
  return found;
}

function chooseSelect(label: string, optionLabel: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!trigger) throw new Error(`找不到下拉：${label}`);
  click(trigger);
  const option = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button !== trigger && button.textContent?.trim() === optionLabel,
  );
  if (!option) throw new Error(`找不到选项：${optionLabel}`);
  click(option);
}

function Harness({
  initialColumns,
  initialFrozen = 2,
  onSave,
  onCancel,
}: {
  initialColumns: QftRentColumnDef[];
  initialFrozen?: number;
  onSave: (draft: QftColumnSettingsDraft) => void | Promise<void>;
  onCancel: () => void;
}) {
  const [open, setOpen] = useState(true);
  return (
    <div>
      <button type="button" aria-label="重开列设置" onClick={() => setOpen(true)}>
        重开列设置
      </button>
      {open && (
        <QftColumnSettingsModal
          columns={initialColumns}
          frozenColCount={initialFrozen}
          rowDensity="COMPACT"
          businessType="WHOLE"
          onCancel={() => {
            setOpen(false);
            onCancel();
          }}
          onSave={onSave}
        />
      )}
    </div>
  );
}

describe('列设置弹层（9.6 复审 #1/#2/#3/#5）', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  async function renderHarness(
    onSave: (draft: QftColumnSettingsDraft) => void | Promise<void> = vi.fn(),
    onCancel: () => void = vi.fn(),
    initialColumns: QftRentColumnDef[] = resolveQftRentColumns('WHOLE'),
    initialFrozen = 2,
  ) {
    await act(async () => {
      root.render(
        <Harness
          initialColumns={initialColumns}
          initialFrozen={initialFrozen}
          onSave={onSave}
          onCancel={onCancel}
        />,
      );
    });
    return { onSave, onCancel, initialColumns };
  }

  it('默认只渲染已采 29 项，旧存档列不混进已采顺序', async () => {
    await renderHarness();
    const options = host.querySelectorAll('[data-testid^="qft-column-option-"]');
    expect(options).toHaveLength(29);
    expect(host.querySelector('[data-testid="qft-column-option-houseCode"]')).not.toBeNull();
    expect(host.textContent).not.toContain('待采集');
  });

  it('图钉只标记表格实际冻结的可见列，隐藏列不能被打上图钉', async () => {
    await renderHarness();
    const storeName = host.querySelector('[data-testid="qft-column-option-storeName"] [data-frozen]');
    const propertyAddress = host.querySelector('[data-testid="qft-column-option-propertyAddress"] [data-frozen]');
    const houseCode = host.querySelector<HTMLButtonElement>(
      '[data-testid="qft-column-option-houseCode"] [data-frozen]',
    );
    expect(storeName?.getAttribute('data-frozen')).toBe('true');
    expect(propertyAddress?.getAttribute('data-frozen')).toBe('true');
    expect(houseCode?.getAttribute('data-frozen')).toBe('false');
    expect(houseCode?.disabled).toBe(true);
    expect(host.querySelectorAll('[data-frozen="true"]')).toHaveLength(2);
  });

  it('历史可见的旧列实际被冻结时也必须打图钉，「已冻结 N」取实际冻结集合', async () => {
    const columns = resolveQftRentColumns('WHOLE').map((column) => ({
      ...column,
      visible: column.key === 'storeName' || column.key === 'butlerName',
    }));
    await renderHarness(vi.fn(), vi.fn(), columns, 2);

    const storePin = host.querySelector('[data-testid="qft-column-option-storeName"] [data-frozen]');
    const pendingPin = host.querySelector(
      '[data-testid="qft-pending-column-option-butlerName"] [data-frozen]',
    );
    expect(storePin?.getAttribute('data-frozen')).toBe('true');
    expect(pendingPin?.getAttribute('data-frozen')).toBe('true');
    expect(host.querySelectorAll('[data-frozen="true"]')).toHaveLength(2);
    expect(host.querySelector('[data-testid="qft-frozen-count"]')?.textContent).toBe(
      '已冻结 2 / 5 列',
    );
  });

  it('只剩 1 个可见列时即使草稿冻结 5 列，也只显示实际冻结 1 列', async () => {
    const columns = resolveQftRentColumns('WHOLE').map((column) => ({
      ...column,
      visible: column.key === 'storeName',
    }));
    await renderHarness(vi.fn(), vi.fn(), columns, 5);
    expect(host.querySelectorAll('[data-frozen="true"]')).toHaveLength(1);
    expect(host.querySelector('[data-testid="qft-frozen-count"]')?.textContent).toBe(
      '已冻结 1 / 5 列',
    );
  });

  it('点遮罩关闭列设置，不保存草稿', async () => {
    const onSave = vi.fn();
    const onCancel = vi.fn();
    await renderHarness(onSave, onCancel);
    click(host.querySelector('[data-testid="qft-column-settings-backdrop"]'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="qft-column-settings"]')).toBeNull();
  });

  it('勾选、冻结数与列高都改在草稿上，点取消丢弃并恢复原值', async () => {
    const columns = resolveQftRentColumns('WHOLE');
    const houseCode = columns.find((column) => column.key === 'houseCode')!;
    const { onSave, onCancel } = await renderHarness(vi.fn(), vi.fn(), columns);

    const checkbox = host.querySelector<HTMLInputElement>('input[aria-label="显示 房源编号"]');
    if (!checkbox) throw new Error('找不到房源编号勾选框');
    expect(checkbox.checked).toBe(false);
    act(() => {
      checkbox.click();
    });
    expect(checkbox.checked).toBe(true);

    chooseSelect('列高', '大');
    chooseSelect('左侧列冻结数量', '冻结前 4 列');

    click(modalButton('取消', host));
    expect(onSave).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="qft-column-settings"]')).toBeNull();
    // 取消没有改写传入的列对象 / 模块级默认对象。
    expect(houseCode.visible).toBe(false);

    click(host.querySelector('[aria-label="重开列设置"]'));
    const reopened = host.querySelector<HTMLInputElement>('input[aria-label="显示 房源编号"]');
    expect(reopened?.checked).toBe(false);
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="列高"]')?.textContent).toContain('小');
    expect(
      host.querySelector<HTMLButtonElement>('button[aria-label="左侧列冻结数量"]')?.textContent,
    ).toContain('冻结前 2 列');
  });

  it('保存才写回：草稿交给父级，原始列对象保持不变', async () => {
    const columns = resolveQftRentColumns('WHOLE');
    const houseCode = columns.find((column) => column.key === 'houseCode')!;
    const onSave = vi.fn();
    await renderHarness(onSave, vi.fn(), columns);

    const checkbox = host.querySelector<HTMLInputElement>('input[aria-label="显示 房源编号"]');
    act(() => {
      checkbox?.click();
    });
    await clickAsync(modalButton('保存', host));

    expect(onSave).toHaveBeenCalledTimes(1);
    const draft = onSave.mock.calls[0]?.[0] as QftColumnSettingsDraft;
    expect(draft.columns.find((column) => column.key === 'houseCode')?.visible).toBe(true);
    expect(draft.frozenColCount).toBe(2);
    expect(draft.rowDensity).toBe('COMPACT');
    expect(houseCode.visible).toBe(false);
  });

  it('保存 403 时在弹层内提示，不静默关闭', async () => {
    const onSave = vi.fn(async () => {
      throw new Error('403 仅企业级管理员可修改全公司共享视图');
    });
    await renderHarness(onSave);
    await clickAsync(modalButton('保存', host));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('保存列设置失败');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('403');
    expect(host.querySelector('[data-testid="qft-column-settings"]')).not.toBeNull();
  });

  it('旧存档里可见的未采列单独标「待采集」，不与已采项混排', async () => {
    const columns = resolveQftRentColumns('WHOLE').map((column) =>
      column.key === 'butlerName' ? { ...column, visible: true } : column,
    );
    await renderHarness(vi.fn(), vi.fn(), columns);
    expect(host.querySelectorAll('[data-testid^="qft-column-option-"]')).toHaveLength(29);
    expect(host.textContent).toContain('旧存档列（未采集，可在此关闭）');
    expect(host.querySelector('input[aria-label="显示 房源管家"]')).not.toBeNull();
    expect(host.textContent).toContain('待采集');
  });

  it('草稿工具函数深拷贝列对象，切换可见性不污染源数组', () => {
    const columns = resolveQftRentColumns('CENTRALIZED');
    const source = columns.find((column) => column.key === 'doorNumber')!;
    const draft = createQftColumnSettingsDraft(columns, 99, 'RELAXED');
    expect(draft.frozenColCount).toBe(5);
    const next = toggleQftColumnSettingsDraftVisibility(draft, 'doorNumber', false);
    expect(next.columns.find((column) => column.key === 'doorNumber')?.visible).toBe(false);
    expect(draft.columns.find((column) => column.key === 'doorNumber')?.visible).toBe(true);
    expect(source.visible).toBe(true);
  });

  it('切企后弹层草稿按新身份重建，保存不会带旧身份草稿', async () => {
    const onSave = vi.fn();
    function IdentityHarness() {
      const [identity, setIdentity] = useState<'A' | 'B'>('A');
      const columns =
        identity === 'A'
          ? resolveQftRentColumns('WHOLE')
          : resolveQftRentColumns('WHOLE').map((column) =>
              column.key === 'houseCode' ? { ...column, visible: true } : column,
            );
      return (
        <div>
          <button type="button" aria-label="切换企业" onClick={() => setIdentity('B')}>
            切换企业
          </button>
          <QftColumnSettingsModal
            identityKey={identity === 'A' ? 'company-a::member-1::ROOM_WHOLE' : 'company-b::member-1::ROOM_WHOLE'}
            columns={columns}
            frozenColCount={identity === 'A' ? 2 : 4}
            rowDensity={identity === 'A' ? 'COMPACT' : 'RELAXED'}
            businessType="WHOLE"
            onCancel={vi.fn()}
            onSave={onSave}
          />
        </div>
      );
    }
    await act(async () => {
      root.render(<IdentityHarness />);
    });
    const before = host.querySelector<HTMLInputElement>('input[aria-label="显示 房源编号"]');
    expect(before?.checked).toBe(false);

    // 先改一次草稿，再切企：旧草稿必须被丢弃，改为按新身份数据起稿。
    act(() => {
      host.querySelector<HTMLInputElement>('input[aria-label="显示 房源编号"]')?.click();
    });
    await clickAsync(host.querySelector('[aria-label="切换企业"]'));

    const after = host.querySelector<HTMLInputElement>('input[aria-label="显示 房源编号"]');
    expect(after?.checked).toBe(true);
    expect(
      host.querySelector<HTMLButtonElement>('button[aria-label="左侧列冻结数量"]')?.textContent,
    ).toContain('冻结前 4 列');

    await clickAsync(modalButton('保存', host));
    const draft = onSave.mock.calls[0]?.[0] as QftColumnSettingsDraft;
    expect(draft.frozenColCount).toBe(4);
    expect(draft.rowDensity).toBe('RELAXED');
    expect(draft.columns.find((column) => column.key === 'houseCode')?.visible).toBe(true);
  });

  it('普通父级刷新（列/冻结数/行高变化但身份不变）不重建草稿，保留用户编辑', async () => {
    const columns = resolveQftRentColumns('WHOLE');
    await renderHarness(vi.fn(), vi.fn(), columns, 2);

    const checkbox = host.querySelector<HTMLInputElement>('input[aria-label="显示 房源编号"]');
    expect(checkbox?.checked).toBe(false);
    act(() => {
      checkbox?.click();
    });
    chooseSelect('左侧列冻结数量', '冻结前 4 列');

    // 父级列表刷新带来新的初始值，但 businessType / identityKey 未变。
    const refreshedColumns = resolveQftRentColumns('WHOLE').map((column) =>
      column.key === 'butlerName' ? { ...column, visible: true } : column,
    );
    await act(async () => {
      root.render(
        <Harness
          initialColumns={refreshedColumns}
          initialFrozen={1}
          onSave={vi.fn()}
          onCancel={vi.fn()}
        />,
      );
    });

    const after = host.querySelector<HTMLInputElement>('input[aria-label="显示 房源编号"]');
    expect(after?.checked).toBe(true);
    expect(
      host.querySelector<HTMLButtonElement>('button[aria-label="左侧列冻结数量"]')?.textContent,
    ).toContain('冻结前 4 列');
  });
});
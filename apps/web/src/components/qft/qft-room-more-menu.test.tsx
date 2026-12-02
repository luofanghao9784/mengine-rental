// @vitest-environment jsdom

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import React from 'react';
import { act } from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildQftRoomMoreGroups,
  QFT_ROOM_MORE_DELIVERY_APPROVAL_DISABLED_NOTICE,
  QFT_ROOM_MORE_LEASED_MENU_WIDTH,
  QftRoomMoreMenuGroups,
  resolveQftRoomDepositColumnTarget,
  resolveQftRoomMoreMenuHeight,
  resolveQftRoomMoreMenuLayout,
  resolveQftRoomMoreMenuPosition,
} from './qft-room-more-menu';

const OPTIONS = { canEditSalesman: true, canDeleteRoom: true };
const LIST_OPTIONS = { ...OPTIONS, canManageWorkOrders: true, isListRow: true };

const SETTINGS = ['列表功能设置'];
const VACANT_OPERATIONS = ['添加跟进', '快速做账', '添加备注'];
const JOINT_VACANT_OPERATIONS = ['添加跟进', '快速做账', '删除房间', '添加备注'];
const DELIVERY = ['创建交割单'];
const FLAGS = ['设为脏房', '设为配置', '冻结房间'];
const FROZEN_FLAGS = ['设为脏房', '设为配置', '解冻房间'];
const TENANT_SECTIONS = [['租客账单'], ['登记维修', '登记保洁'], ['首月代金券', '现金抵用券']];
const LEASED_OPERATIONS = ['批量修改业务员', '快速做账', '添加欠费', '添加跟进', '添加备注', '发送短信'];
const JOINT_LEASED_OPERATIONS = ['批量修改业务员', '快速做账', '添加欠费', '添加跟进', '删除房间', '添加备注', '发送短信'];
const CONTRACTS = ['电子合同', '纸质合同'];
const LEASED_ACTIONS = ['换房', '原条件换房', '转租', '延期'];
const EXPIRED_ACTIONS = ['退房', '换房', '原条件换房', '转租', '续约', '延期'];

function labelsOf(groups: ReturnType<typeof buildQftRoomMoreGroups>): string[] {
  return groups.flatMap((group) => group.items.map((item) => item.label));
}

function clickButton(text: string) {
  const button = [...document.querySelectorAll('button')].find((item) => item.textContent?.includes(text));
  if (!button) throw new Error(`未找到按钮：${text}`);
  button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

function renderMenu(props: Partial<React.ComponentProps<typeof QftRoomMoreMenuGroups>> = {}) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(
      <QftRoomMoreMenuGroups
        room={{ leaseState: 'VACANT' }}
        groups={buildQftRoomMoreGroups({ leaseState: 'VACANT' }, OPTIONS)}
        deliveryApprovalEnabled={false}
        onAction={vi.fn()}
        onNotice={vi.fn()}
        onToggleFlag={vi.fn()}
        {...props}
      />,
    );
  });
  return { host, root };
}

describe('房间「更多」菜单分组', () => {
  let root: Root | null = null;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    document.body.innerHTML = '';
  });

  it.each([
    { name: '整租未租', room: { businessType: 'WHOLE', leaseState: 'VACANT' }, expected: [SETTINGS, VACANT_OPERATIONS, DELIVERY, FLAGS] },
    { name: '整租已定', room: { businessType: 'WHOLE', leaseState: 'RESERVED' }, expected: [SETTINGS, VACANT_OPERATIONS, DELIVERY, FLAGS] },
    { name: '整租已租', room: { businessType: 'WHOLE', leaseState: 'LEASED' }, expected: [SETTINGS, ...TENANT_SECTIONS, LEASED_OPERATIONS, CONTRACTS, LEASED_ACTIONS, FLAGS] },
    { name: '整租已到期', room: { businessType: 'WHOLE', leaseState: 'EXPIRED' }, expected: [SETTINGS, ...TENANT_SECTIONS, LEASED_OPERATIONS, CONTRACTS, EXPIRED_ACTIONS, FLAGS] },
    { name: '整租冻结', room: { businessType: 'WHOLE', leaseState: 'VACANT', isFrozen: true }, expected: [SETTINGS, VACANT_OPERATIONS, DELIVERY, FROZEN_FLAGS] },
    { name: '合租未租', room: { businessType: 'JOINT', leaseState: 'VACANT' }, expected: [SETTINGS, JOINT_VACANT_OPERATIONS, DELIVERY, FLAGS] },
    { name: '合租已租', room: { businessType: 'JOINT', leaseState: 'LEASED' }, expected: [SETTINGS, ...TENANT_SECTIONS, JOINT_LEASED_OPERATIONS, CONTRACTS, LEASED_ACTIONS, FLAGS] },
    { name: '合租已到期', room: { businessType: 'JOINT', leaseState: 'EXPIRED' }, expected: [SETTINGS, ...TENANT_SECTIONS, JOINT_LEASED_OPERATIONS, CONTRACTS, EXPIRED_ACTIONS, FLAGS] },
    { name: '合租冻结', room: { businessType: 'JOINT', leaseState: 'VACANT', isFrozen: true }, expected: [SETTINGS, JOINT_VACANT_OPERATIONS, DELIVERY, FROZEN_FLAGS] },
    { name: '已租并冻结', room: { businessType: 'WHOLE', leaseState: 'LEASED', isFrozen: true }, expected: [SETTINGS, ...TENANT_SECTIONS, LEASED_OPERATIONS, CONTRACTS, LEASED_ACTIONS, FROZEN_FLAGS] },
  ])('$name：按顺序显示分段和菜单项，无分组标题', ({ room, expected }) => {
    const rendered = renderMenu({ room, groups: buildQftRoomMoreGroups(room, LIST_OPTIONS) });
    root = rendered.root;
    const sections = Array.from(rendered.host.children);
    expect(sections.map((section) => Array.from(section.children, (item) => ({
      tag: item.tagName,
      label: item.textContent?.replace(/\s*(待采集|未接入)$/, '').trim(),
    })))).toEqual(
      expected.map((labels, index) => labels.map((label) => ({
        tag: index === expected.length - 1 ? 'LABEL' : 'BUTTON',
        label,
      }))),
    );
    expect(sections.slice(0, -1).every((section) => section.classList.contains('border-b'))).toBe(true);
  });

  it('合租已定、集中管理列表和整租房态卡保留原菜单', () => {
    for (const room of [
      { businessType: 'JOINT', leaseState: 'RESERVED' },
      { businessType: 'CENTRALIZED', leaseState: 'LEASED' },
    ]) {
      expect(buildQftRoomMoreGroups(room, LIST_OPTIONS)).toEqual(buildQftRoomMoreGroups(room, OPTIONS));
    }
    const card = buildQftRoomMoreGroups({ businessType: 'WHOLE', leaseState: 'LEASED' }, OPTIONS);
    expect(card.map((group) => group.title)).toEqual([
      '账单管理', '维修/保洁', '代金券', '更多操作', '合同', '退/续/延/换/原/转', '物品增减', '装修管理', '运营状态',
    ]);
  });

  it('已采列表隐藏无权限项，且不保留空的维修/保洁分段', () => {
    const options = { ...LIST_OPTIONS, canEditSalesman: false, canDeleteRoom: false, canManageWorkOrders: false };
    const leased = buildQftRoomMoreGroups({ businessType: 'JOINT', leaseState: 'LEASED' }, options);
    expect(leased.map((group) => group.items.map((item) => item.label))).toEqual([
      SETTINGS,
      ['租客账单'],
      ['首月代金券', '现金抵用券'],
      ['快速做账', '添加欠费', '添加跟进', '添加备注', '发送短信'],
      CONTRACTS,
      LEASED_ACTIONS,
      FLAGS,
    ]);
    const vacant = buildQftRoomMoreGroups({ businessType: 'JOINT', leaseState: 'VACANT' }, options);
    expect(vacant.map((group) => group.items.map((item) => item.label))).toEqual([SETTINGS, VACANT_OPERATIONS, DELIVERY, FLAGS]);
  });

  it.each(['VACANT', 'LEASED'])('可通过房源写权限开关隐藏 %s 菜单里的跟进和备注', (leaseState) => {
    const room = { businessType: 'WHOLE', leaseState };
    for (const options of [OPTIONS, LIST_OPTIONS]) {
      const visible = labelsOf(buildQftRoomMoreGroups(room, { ...options, canWriteHousing: true }));
      expect(visible).toContain('添加跟进');
      expect(visible).toContain('添加备注');
      expect(labelsOf(buildQftRoomMoreGroups(room, { ...options, canWriteHousing: false }))).toEqual(
        visible.filter((label) => label !== '添加跟进' && label !== '添加备注'),
      );
    }
  });

  it('列表功能设置只提示待核，未接入与禁用占位项不能触发办理', () => {
    const onAction = vi.fn();
    const onNotice = vi.fn();
    const onToggleFlag = vi.fn();
    const room = { businessType: 'WHOLE', leaseState: 'LEASED' };
    const rendered = renderMenu({ room, groups: buildQftRoomMoreGroups(room, LIST_OPTIONS), onAction, onNotice, onToggleFlag });
    root = rendered.root;
    act(() => clickButton('列表功能设置'));
    const disabled = Array.from(rendered.host.querySelectorAll<HTMLButtonElement>('button:disabled'));
    expect(disabled.map((button) => button.textContent)).toEqual(['发送短信未接入', '电子合同未接入', '纸质合同待采集']);
    act(() => disabled.forEach((button) => button.click()));
    expect(onNotice.mock.calls).toEqual([['列表功能设置待核']]);
    expect(onAction).not.toHaveBeenCalled();
    expect(onToggleFlag).not.toHaveBeenCalled();
  });

  it('冻结列表最后的解冻复选框保持勾选，点击仍触发 isFrozen 切换', () => {
    const room = { businessType: 'WHOLE', leaseState: 'VACANT', isFrozen: true };
    const onToggleFlag = vi.fn();
    const rendered = renderMenu({ room, groups: buildQftRoomMoreGroups(room, LIST_OPTIONS), onToggleFlag });
    root = rendered.root;
    const flags = Array.from(rendered.host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
    expect(flags.map((input) => input.checked)).toEqual([false, false, true]);
    act(() => flags[2].click());
    expect(onToggleFlag.mock.calls).toEqual([['isFrozen']]);
  });

  it('集中已租按规格 DOM 顺序输出九个分组与全部项', () => {
    const groups = buildQftRoomMoreGroups({ businessType: 'CENTRALIZED', leaseState: 'LEASED' }, LIST_OPTIONS);
    expect(groups.map((group) => group.title)).toEqual([
      '账单管理',
      '维修/保洁',
      '代金券',
      '更多操作',
      '合同',
      '退/续/延/换/原/转',
      '物品增减',
      '装修管理',
      '运营状态',
    ]);
    expect(groups.map((group) => group.items.map((item) => item.label))).toEqual([
      ['租客账单'],
      ['登记维修', '登记保洁'],
      ['首月代金券', '现金抵用券'],
      ['批量修改业务员', '快速做账', '添加欠费', '添加跟进', '删除房间', '添加备注', '发送短信'],
      ['电子合同', '纸质合同', '创建交割单'],
      ['续约', '延期', '退房', '换房', '原条件换房', '转租'],
      ['物品搬出', '物品增配', '批量增配'],
      ['添加进展', '装修结束'],
      ['设为脏房', '设为配置', '冻结房间'],
    ]);
    const items = groups.flatMap((group) => group.items);
    expect(items.find((item) => item.label === '发送短信')).toMatchObject({ kind: 'unwired' });
    expect(items.find((item) => item.label === '电子合同')).toMatchObject({ kind: 'unwired' });
    expect(items.find((item) => item.label === '纸质合同')).toMatchObject({ kind: 'pending' });
    expect(items.find((item) => item.label === '物品增配')).toMatchObject({ kind: 'pending' });
    expect(items.find((item) => item.label === '添加进展')).toMatchObject({ kind: 'pending' });
  });

  it('空置房态卡沿用四组，不含登记定金、物品增配、装修、代金券、纸质合同', () => {
    const groups = buildQftRoomMoreGroups({ leaseState: 'VACANT' }, OPTIONS);
    expect(groups.map((group) => group.title)).toEqual(['维修/保洁', '更多操作', '交割单', '运营状态']);
    expect(groups.map((group) => group.items.map((item) => item.label))).toEqual([
      ['登记维修', '登记保洁'],
      ['添加跟进', '快速做账', '添加备注'],
      ['创建交割单'],
      ['设为脏房', '设为配置', '冻结房间'],
    ]);
    const labels = labelsOf(groups);
    for (const absent of ['登记定金', '登记租客', '物品搬出', '物品增配', '批量增配', '添加进展', '装修结束', '首月代金券', '现金抵用券', '电子合同', '纸质合同']) {
      expect(labels).not.toContain(absent);
    }
  });

  it('无工单管理权限时菜单不出现登记维修/登记保洁，与房间详情入口一致', () => {
    const options = { ...OPTIONS, canManageWorkOrders: false };
    for (const leaseState of ['VACANT', 'LEASED'] as const) {
      const groups = buildQftRoomMoreGroups({ leaseState }, options);
      const labels = labelsOf(groups);
      expect(labels.includes('登记维修')).toBe(false);
      expect(labels.includes('登记保洁')).toBe(false);
      expect(groups.map((group) => group.title).includes('维修/保洁')).toBe(false);
    }
  });

  it.each(['VACANT', 'LEASED'] as const)('%s：无房源写权限时隐藏跟进和备忘入口', (leaseState) => {
    const room = { leaseState };
    const groups = buildQftRoomMoreGroups(room, { ...OPTIONS, canWriteHousing: false });
    const rendered = renderMenu({ room, groups });
    root = rendered.root;
    const labels = [...rendered.host.querySelectorAll('button')].map((button) => button.textContent?.trim());
    expect(labels).not.toContain('添加跟进');
    expect(labels).not.toContain('添加备注');
    expect(labels).toContain('快速做账');
  });

  it('运营状态项渲染为复选框，并随房间标记显示勾选状态', () => {
    const html = renderToStaticMarkup(
      <QftRoomMoreMenuGroups
        room={{ leaseState: 'VACANT', isDirty: true, isConfiguring: false, isFrozen: true }}
        groups={buildQftRoomMoreGroups({ leaseState: 'VACANT' }, OPTIONS)}
        deliveryApprovalEnabled={false}
        onAction={vi.fn()}
        onNotice={vi.fn()}
        onToggleFlag={vi.fn()}
      />,
    );
    expect(html.match(/type="checkbox"/g)).toHaveLength(3);
    expect(html).toContain('设为脏房');
    expect(html).toContain('设为配置');
    expect(html).toContain('冻结房间');
    expect(html).toContain('checked=""');
  });

  it('发送短信与电子合同显示未接入，未采表单显示待采集', () => {
    const html = renderToStaticMarkup(
      <QftRoomMoreMenuGroups
        room={{ leaseState: 'LEASED' }}
        groups={buildQftRoomMoreGroups({ leaseState: 'LEASED' }, OPTIONS)}
        deliveryApprovalEnabled={false}
        onAction={vi.fn()}
        onNotice={vi.fn()}
        onToggleFlag={vi.fn()}
      />,
    );
    expect(html).toContain('发送短信');
    expect(html).toContain('电子合同');
    expect(html.match(/>未接入</g)).toHaveLength(2);
    expect(html).toContain('>待采集<');
  });

  it('整租已租列表菜单「原条件换房」「转租」「延期」带待采集角标，其余办理项不带', () => {
    const room = { businessType: 'WHOLE', leaseState: 'LEASED' };
    const rendered = renderMenu({
      room,
      groups: buildQftRoomMoreGroups(room, LIST_OPTIONS),
    });
    root = rendered.root;
    const badged = [...rendered.host.querySelectorAll('button[type="button"]')]
      .filter((button) => button.querySelector('[data-pending-collection]'))
      .map((button) => button.textContent?.replace('待采集', '').trim());
    expect(badged).toEqual(['原条件换房', '转租', '延期']);
    expect(rendered.host.querySelectorAll('[data-pending-collection]')).toHaveLength(3);
  });

  it('无批量修改业务员或删除权限时不渲染对应菜单项', () => {
    const groups = buildQftRoomMoreGroups(
      { leaseState: 'LEASED' },
      { canEditSalesman: false, canDeleteRoom: false },
    );
    const labels = labelsOf(groups);
    expect(labels).not.toContain('批量修改业务员');
    expect(labels).not.toContain('删除房间');
    expect(labels).toContain('快速做账');
    expect(labels).toContain('添加备注');
    expect(labels).toContain('发送短信');
  });

  it('勾选运营状态复选框触发对应标记切换', () => {
    const onToggleFlag = vi.fn();
    const rendered = renderMenu({
      room: { leaseState: 'VACANT', isDirty: false, isConfiguring: false, isFrozen: false },
      onToggleFlag,
    });
    root = rendered.root;
    const firstFlag = rendered.host.querySelector('input[type="checkbox"]');
    expect(firstFlag).not.toBeNull();
    act(() => {
      firstFlag?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onToggleFlag).toHaveBeenCalledWith('isDirty');
  });

  it('整租未租列表未开启交割单审批时点击创建交割单，提示规格原文', () => {
    const room = { businessType: 'WHOLE', leaseState: 'VACANT' };
    const onAction = vi.fn();
    const onNotice = vi.fn();
    const rendered = renderMenu({ room, groups: buildQftRoomMoreGroups(room, LIST_OPTIONS), onAction, onNotice });
    root = rendered.root;
    act(() => {
      clickButton('创建交割单');
    });
    expect(onNotice).toHaveBeenCalledWith(QFT_ROOM_MORE_DELIVERY_APPROVAL_DISABLED_NOTICE);
    expect(onNotice.mock.calls[0]?.[0]).toBe('您未开启交割单审批设置，未租房间不能登记交割单');
    expect(onAction).not.toHaveBeenCalled();
  });

  it('已租房态卡点击创建交割单进入现有交割入口', () => {
    const onAction = vi.fn();
    const onNotice = vi.fn();
    const rendered = renderMenu({
      room: { leaseState: 'LEASED' },
      groups: buildQftRoomMoreGroups({ leaseState: 'LEASED' }, OPTIONS),
      onAction,
      onNotice,
    });
    root = rendered.root;
    act(() => {
      clickButton('创建交割单');
    });
    expect(onAction).toHaveBeenCalledWith('create_delivery_order');
    expect(onNotice).not.toHaveBeenCalled();
  });

  it('定金入口走列表定金列图标：无定金时添加，有定金时查看记录', () => {
    expect(resolveQftRoomDepositColumnTarget(false)).toBe('add_deposit');
    expect(resolveQftRoomDepositColumnTarget(true)).toBe('view_records');
    expect(labelsOf(buildQftRoomMoreGroups({ leaseState: 'VACANT' }, OPTIONS))).not.toContain('登记定金');
  });

  it('已租 480px 菜单靠右卡片不会超出视口', () => {
    const position = resolveQftRoomMoreMenuPosition(
      { right: 1020, bottom: 200 },
      { menuWidth: 480, viewportWidth: 1024, viewportHeight: 768 },
    );
    expect(position.x).toBe(532);
    expect(position.x + 480).toBeLessThanOrEqual(1024 - 12);
    expect(position.x).toBeGreaterThanOrEqual(12);
    expect(position.y).toBeGreaterThanOrEqual(12);

    const narrow = resolveQftRoomMoreMenuPosition(
      { right: 300, bottom: 760 },
      { menuWidth: 240, menuHeight: 420, viewportWidth: 320, viewportHeight: 768 },
    );
    expect(narrow.x).toBeGreaterThanOrEqual(12);
    expect(narrow.x + 240).toBeLessThanOrEqual(320 - 12);
    expect(narrow.y + 420).toBeLessThanOrEqual(768 - 12);
  });

  it('按菜单实际项数/70vh 上限预留高度，底部菜单仍完整落在 768px 视口内', () => {
    const vacantHeight = resolveQftRoomMoreMenuHeight(
      buildQftRoomMoreGroups({ leaseState: 'VACANT' }, OPTIONS),
      768,
    );
    const leasedHeight = resolveQftRoomMoreMenuHeight(
      buildQftRoomMoreGroups({ leaseState: 'LEASED' }, OPTIONS),
      768,
    );
    // 已租分组多，正文按 70vh 封顶后还要加上标题与内边距。
    expect(vacantHeight).toBeGreaterThan(320);
    expect(vacantHeight).toBeLessThan(leasedHeight);
    expect(leasedHeight).toBe(Math.ceil(768 * 0.7) + 46);

    const position = resolveQftRoomMoreMenuPosition(
      { right: 500, bottom: 760 },
      {
        menuWidth: QFT_ROOM_MORE_LEASED_MENU_WIDTH,
        menuHeight: leasedHeight,
        viewportWidth: 1024,
        viewportHeight: 768,
      },
    );
    expect(position.y).toBeGreaterThanOrEqual(12);
    expect(position.y + leasedHeight).toBeLessThanOrEqual(768 - 12);
    expect(position.y).not.toBe(764);
  });

  it('平铺卡、合租/集中卡「操作」、简约列表「更多」等实际入口都用动态高度，768px 底部不超出视口', () => {
    for (const leaseState of ['VACANT', 'LEASED']) {
      const layout = resolveQftRoomMoreMenuLayout(
        { leaseState },
        OPTIONS,
        { right: 700, bottom: 760 },
        { width: 1024, height: 768 },
      );
      const menuHeight = resolveQftRoomMoreMenuHeight(
        buildQftRoomMoreGroups({ leaseState }, OPTIONS),
        768,
      );
      expect(layout.y).toBeGreaterThanOrEqual(12);
      expect(layout.y + menuHeight).toBeLessThanOrEqual(768 - 12);
    }

    // 实际入口必须共用该布局函数，不能再传固定 320/420。
    const source = readFileSync(
      path.join(__dirname, '../../app/property/property-rent-list-inner.tsx'),
      'utf8',
    );
    expect(source.match(/resolveQftRoomMoreMenuLayout\(/g)).toHaveLength(4);
    expect(source).not.toMatch(/menuHeight: (?:320|420)/);
    expect(source).not.toMatch(/resolveQftRoomMoreMenuPosition\(/);
  });

  it('整租已定使用与未租同宽的菜单，并按无标题的实际分段估算高度', () => {
    const room = { businessType: 'WHOLE', leaseState: 'RESERVED' };
    const height = resolveQftRoomMoreMenuHeight(buildQftRoomMoreGroups(room, LIST_OPTIONS), 768);
    const layout = resolveQftRoomMoreMenuLayout(room, LIST_OPTIONS, { right: 700, bottom: 760 }, { width: 1024, height: 768 });
    expect(height).toBeLessThan(resolveQftRoomMoreMenuHeight(buildQftRoomMoreGroups(room, OPTIONS), 768));
    expect(layout.x).toBe(700 - 240);
    expect(layout.y + height).toBe(768 - 12);
  });
});

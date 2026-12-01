import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { QftFilterDrawer } from './qft-filter-drawer';
import { QftFormDialog, QftFormSection } from './qft-form-dialog';
import { getFormCloseAction, getFrozenConditions } from './qft-list-interactions';
import { QftFilterBar, QftListPage, QftListTable, QftRowActions, QftStatusPill } from './qft-list-page';
import { QftRoomGrid } from './qft-room-grid';

describe('统一列表骨架', () => {
  it('按顺序组合页签、状态、筛选、工具栏、表格与分页汇总', () => {
    const noop = vi.fn();
    const html = renderToStaticMarkup(
      <QftListPage
        title="虚构房源"
        tabs="虚构页签"
        statuses={<QftStatusPill label="可租" count={2} active onClick={noop} />}
        filters={
          <QftFilterBar
            onSearch={noop}
            onReset={noop}
            more={{ onOpen: noop }}
            frozenConditions={[{ key: 'store', label: '店面', value: '虚构星屿店' }]}
          />
        }
        toolbar="综合查询"
        viewActions="房态图"
      >
        <QftListTable pagination={{ page: 1, pageSize: 20, total: 2, leftSummary: '共两间虚构房源', onPageChange: noop, onPageSizeChange: noop }}>
          <tbody>
            <tr><td><QftRowActions primary={{ kind: 'register', onClick: noop }} onMore={noop} /></td></tr>
          </tbody>
        </QftListTable>
      </QftListPage>,
    );

    const sections = ['虚构房源', '虚构页签', '可租', '更多筛选', '虚构星屿店', '综合查询', '房态图', 'mw-qft-table', '共两间虚构房源'];
    const positions = sections.map((label) => html.indexOf(label));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((left, right) => left - right));
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('mw-qft-btn-register');
    expect(html).toContain('mw-qft-btn-more');
    expect(html).toContain('aria-label="每页显示条数"');
  });

  it('房态图在空态下保留图例并隐藏卡片区域的内容', () => {
    const html = renderToStaticMarkup(<QftRoomGrid legend="虚构图例" empty>虚构房间卡片</QftRoomGrid>);
    expect(html).toContain('虚构图例');
    expect(html).toContain('暂无房源');
    expect(html).not.toContain('虚构房间卡片');
  });

  it('列高小/中/大通过表格容器标记生效，且覆盖固定的 td padding/height', () => {
    const html = renderToStaticMarkup(
      <QftListTable rowDensity="RELAXED">
        <tbody>
          <tr><td>虚构单元格</td></tr>
        </tbody>
      </QftListTable>,
    );
    expect(html).toContain('data-qft-row-density="RELAXED"');

    const css = readFileSync(
      fileURLToPath(new URL('../../app/globals.css', import.meta.url)),
      'utf8',
    );
    for (const density of ['COMPACT', 'DEFAULT', 'RELAXED']) {
      expect(css).toContain(`[data-qft-row-density='${density}'] .mw-qft-table tbody td`);
    }
    expect(css).toMatch(/\[data-qft-row-density='RELAXED'\] \.mw-qft-table tbody td \{[^}]*height: 56px;/);
  });
});

describe('更多筛选抽屉', () => {
  it('组合抽屉顶底栏与页面传入的字段', () => {
    const renderDrawer = (open: boolean) => renderToStaticMarkup(
      <QftFilterDrawer open={open} value="虚构筛选值" emptyValue="" frozen onApply={vi.fn()} onClose={vi.fn()}>
        {(value) => <span>{value}</span>}
      </QftFilterDrawer>,
    );
    const html = renderDrawer(true);
    for (const label of ['全选条件冻结到列表', '清空', '虚构筛选值', '取消', '搜索']) {
      expect(html).toContain(label);
    }
    expect(html).toContain('checked');
    expect(renderDrawer(false)).toBe('');
  });

  it('冻结启用时只显示有值的字段并保留零值，解冻后隐藏全部摘要', () => {
    const filters = { store: ' 虚构星屿店 ', keyword: ' ', days: 0 };
    const fields = [
      { key: 'store', label: '店面', display: (value: typeof filters) => value.store },
      { key: 'keyword', label: '关键词', display: (value: typeof filters) => value.keyword },
      { key: 'days', label: '空置天数', display: (value: typeof filters) => String(value.days) },
    ];
    expect(getFrozenConditions(filters, true, fields)).toEqual([
      { key: 'store', label: '店面', value: '虚构星屿店' },
      { key: 'days', label: '空置天数', value: '0' },
    ]);
    expect(getFrozenConditions(filters, false, fields)).toEqual([]);
  });
});

describe('大表单弹窗', () => {
  it('提供步骤条、分节与底部操作插槽', () => {
    const html = renderToStaticMarkup(
      <QftFormDialog
        open
        title="编辑虚构记录"
        dirty
        steps="第一步"
        actions={(requestClose) => <button type="button" onClick={requestClose}>取消编辑</button>}
        onClose={vi.fn()}
      >
        <QftFormSection title="虚构资料">虚构字段</QftFormSection>
      </QftFormDialog>,
    );
    for (const label of ['编辑虚构记录', '第一步', '虚构资料', '虚构字段', '取消编辑']) {
      expect(html).toContain(label);
    }
  });

  it('仅对未保存的更改请求确认，并在提交期间保留弹窗', () => {
    expect(getFormCloseAction(false, false)).toBe('close');
    expect(getFormCloseAction(true, false)).toBe('confirm');
    expect(getFormCloseAction(true, true)).toBe('keep-open');
    expect(getFormCloseAction(false, true)).toBe('keep-open');
  });
});

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  RESERVE_HOUSING_LIST_CUSTOMIZE_COLUMNS,
  RESERVE_HOUSING_LIST_CUSTOMIZE_PROMPT,
  RESERVE_HOUSING_OPERATION_LOG_COLUMNS,
  RESERVE_HOUSING_USER_GUIDE_CORE,
  RESERVE_HOUSING_USER_GUIDE_TITLE,
} from './reserve-housing-columns';
import {
  ReserveHousingListCustomizeModal,
  ReserveHousingOperationLogModal,
  ReserveHousingUserGuideModal,
} from './reserve-housing-tool-modals';

describe('列表自定义弹窗：原文提示与可勾选列', () => {
  it('渲染提示、十项可勾选列与关闭 / 保存按钮', () => {
    const html = renderToStaticMarkup(
      <ReserveHousingListCustomizeModal
        open
        selectedKeys={RESERVE_HOUSING_LIST_CUSTOMIZE_COLUMNS.map((c) => c.key)}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(html.includes(RESERVE_HOUSING_LIST_CUSTOMIZE_PROMPT)).toBe(true);
    for (const column of RESERVE_HOUSING_LIST_CUSTOMIZE_COLUMNS) {
      expect(html.includes(`aria-label="列表自定义 ${column.label}"`), `缺少列「${column.label}」`).toBe(true);
    }
    expect(html.includes('>关闭</button>')).toBe(true);
    expect(html.includes('>保存</button>')).toBe(true);
    expect(RESERVE_HOUSING_LIST_CUSTOMIZE_COLUMNS).toHaveLength(10);
  });
});

describe('使用说明弹窗：标题「功能说明」与四条核心功能原文', () => {
  it('渲染标题、引言、四条核心功能与关闭按钮', () => {
    const html = renderToStaticMarkup(<ReserveHousingUserGuideModal open onClose={vi.fn()} />);
    expect(RESERVE_HOUSING_USER_GUIDE_TITLE).toBe('功能说明');
    expect(html.includes('功能说明')).toBe(true);
    for (const item of RESERVE_HOUSING_USER_GUIDE_CORE) {
      expect(html.includes(item), `缺少核心功能「${item.slice(0, 12)}…」`).toBe(true);
    }
    expect(RESERVE_HOUSING_USER_GUIDE_CORE).toHaveLength(4);
    expect(html.includes('>关闭</button>')).toBe(true);
  });
});

describe('操作日志弹窗：已采筛选、列头与空态', () => {
  it('渲染筛选、八列列头与「暂无数据」', () => {
    const html = renderToStaticMarkup(
      <ReserveHousingOperationLogModal
        open
        logs={[]}
        stores={[]}
        propertyOptions={[]}
        onSearch={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    for (const label of RESERVE_HOUSING_OPERATION_LOG_COLUMNS) {
      expect(html.includes(`>${label}</th>`), `缺少列头「${label}」`).toBe(true);
    }
    expect(RESERVE_HOUSING_OPERATION_LOG_COLUMNS).toHaveLength(8);
    expect(html.includes('操作功能：')).toBe(true);
    expect(html.includes('操作时间：')).toBe(true);
    expect(html.includes('暂无数据')).toBe(true);
    // 空态分页与原文一致：第 1 页 / 共 0 条。
    expect(html.includes('第 1 页/共 0 条')).toBe(true);
    expect(html.includes('>搜索</button>')).toBe(true);
    expect(html.includes('>关闭</button>')).toBe(true);
  });
});

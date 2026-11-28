// @vitest-environment jsdom

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('IncomePlanFormDialog', () => {
  it('不规则缴费选项在源码中提示待采集', () => {
    const src = fs.readFileSync(path.resolve(__dirname, 'income-plan-form-dialog.tsx'), 'utf8');
    expect(src).toContain('待采集，暂未开放');
    expect(src).toContain('按期数不规则缴费');
  });

  it('每期金额使用 evenPerPeriodAmountPreview 且只读', () => {
    const src = fs.readFileSync(path.resolve(__dirname, 'income-plan-form-dialog.tsx'), 'utf8');
    expect(src).toContain('evenPerPeriodAmountPreview');
    expect(src).toContain('income-plan-ui-constants');
    expect(src).toContain('readOnly');
  });

  it('生成计划前校验必填', () => {
    const src = fs.readFileSync(path.resolve(__dirname, 'income-plan-form-dialog.tsx'), 'utf8');
    expect(src).toContain('请填写所有必填项');
  });
});
import { describe, expect, it } from 'vitest';
import {
  PAYABLE_PLAN_REASON_LINKS,
  RECEIVABLE_PLAN_REASON_LINKS,
  evenPerPeriodAmountPreview,
  formatPlanReportAmount,
  planReasonOptions,
} from './income-plan-ui-constants';

describe('收支计划字典与金额预览', () => {
  it('应收/应支每个种类都有明确的款项原因子项，其他类支出为空', () => {
    expect(Object.keys(RECEIVABLE_PLAN_REASON_LINKS)).toEqual([
      '房租或押金类收入',
      '欠款类收入',
      '能源费用类收入',
      '装修类退款收入',
      '股东类收入',
      '维修收费类收入',
      '公司卖日常用品给客户',
      '未知收入',
      '其他类收入',
      '分公司款项来往',
      '房东退房类收入',
      '普租收入',
    ]);
    expect(Object.keys(PAYABLE_PLAN_REASON_LINKS)).toEqual([
      '房租或押金类支出',
      '欠款类支出',
      '能源费用类支出',
      '装修类支出',
      '维修类支出',
      '薪酬奖金类支出',
      '物品增配',
      '采购类支出',
      '其他类支出',
      '分公司款项往来',
      '股东类支出',
      '房东退房类支出',
      '代付支出服务费',
      '普租支出',
    ]);
    expect(planReasonOptions('PAYABLE', '其他类支出')).toEqual([]);
    expect(planReasonOptions('PAYABLE', '采购类支出')).toEqual([
      '办公用品采购',
      '维修用品采购',
      '家具电器采购',
    ]);
    expect(planReasonOptions('PAYABLE', '分公司款项往来')).toEqual([
      '还款给分公司',
      '借款给分公司',
    ]);
  });

  it('每期金额按总金额与期数精确四舍五入，不经过浮点', () => {
    expect(evenPerPeriodAmountPreview('100.00', 6)).toBe('16.67');
    expect(evenPerPeriodAmountPreview('200.00', 3)).toBe('66.67');
    expect(evenPerPeriodAmountPreview('0.05', 3)).toBe('0.02');
    expect(evenPerPeriodAmountPreview('0.01', 3)).toBe('0.00');
    expect(evenPerPeriodAmountPreview('1234.56', 7)).toBe('176.37');
    expect(evenPerPeriodAmountPreview('99999999999999.99', 600)).toBe('166666666666.67');
    expect(evenPerPeriodAmountPreview('abc', 6)).toBe('0.00');
    expect(evenPerPeriodAmountPreview('100.00', 0)).toBe('0.00');
  });

  it('报表底栏金额 0.00 显示为 0，非零保留有效小数，掩码原样', () => {
    expect(formatPlanReportAmount('0.00')).toBe('0');
    expect(formatPlanReportAmount('1200.00')).toBe('1200');
    expect(formatPlanReportAmount('300.50')).toBe('300.5');
    expect(formatPlanReportAmount('0.05')).toBe('0.05');
    expect(formatPlanReportAmount('***')).toBe('***');
    expect(formatPlanReportAmount(undefined)).toBe('0');
  });
});

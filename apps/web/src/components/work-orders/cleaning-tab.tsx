'use client';

import React from 'react';
import { FilterAndTools, WorkOrderKindTable, type WorkOrderTabProps } from './repair-tab';

export const CLEANING_COLUMN_HEADERS = [
  '保洁编号',
  '房源编号',
  '店面',
  '物业地址',
  '户型',
  '登记时间',
  '保洁类型',
  '保洁详情',
  '业务类型',
  '责任归属',
  '登记人',
  '期望时间',
  '客户电话',
  '保洁人员',
  '任务领取',
  '进展',
  '完成时间',
  '收租客费',
  '是否交差',
  '回访结果',
  '回访时间',
  '审核入账',
  '是否允许直接进门',
  '派单人',
  '派单时间',
  '工单管家',
  '其他操作',
] as const;

export function CleaningTab(props: WorkOrderTabProps) {
  return (
    <div data-testid="cleaning-tab">
      <p className="sr-only">新建表单待采集，当前沿用已有登记弹窗。</p>
      <FilterAndTools typeLabel="保洁类型" createLabel="登记保洁" props={props} />
      <WorkOrderKindTable headers={CLEANING_COLUMN_HEADERS} kind="CLEANING" emptyText="暂无数据" props={props} />
    </div>
  );
}

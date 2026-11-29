'use client';

import React from 'react';
import { QftPagination } from '@/components/qft-pagination';

/**
 * 房间详情 · 财务类 tab（batch-B 第 1 节已采）。
 *
 * 详情接口目前只返回 tabCounts，没有这三个 tab 的明细行，也没有逐列字段。
 * 因此这里只铺已采到的列头、空态、拦截文案与分页形态；有计数但无明细时
 * 明确显示「待采集」，不编列值、不发写请求、不改金额口径。
 */

export const QFT_OTHER_PLAN_COLUMNS = [
  '计划类型',
  '收入/支出种类',
  '收入/支出原因',
  '应缴时间',
  '有效期',
  '缴费方式',
  '应收付金额',
  '审核',
  '是否收付款',
  '实收付金额',
  '备注',
  '操作',
] as const;

export const QFT_FINANCE_FLOW_COLUMNS = [
  '收付款人',
  '流水来源',
  '入账日期',
  '应收支时间',
  '登记日期',
  '交易方式',
  '收支账号',
  '逾期费',
  '应收付金额',
  '实收付金额',
  '备注',
  '审核',
  '复核',
  '出纳',
  '操作',
] as const;

export const QFT_ARREARS_COLUMNS = [
  '欠款类型',
  '姓名',
  '身份',
  '欠款时间',
  '还款期限',
  '欠款说明',
  '欠款总金额（元）',
  '剩余欠款（元）',
  '录入人员',
  '还款状态',
  '其他操作',
] as const;

export const QFT_NO_TENANT_OTHER_PLAN_TEXT = '该房间下无租客，无法添加其他收支计划！';
export const QFT_NO_TENANT_ARREARS_TEXT = '该房间下无租客，暂无欠款记录！';
export const QFT_FINANCE_EMPTY_TEXT = '暂无数据';

const TABLE_HEADER_CLASS =
  'border-b border-[#edf1f7] bg-[#f7f9fc] text-[#526077]';
const TABLE_HEAD_CLASS = 'whitespace-nowrap px-3 py-2.5 text-left text-[12px] font-medium';
const TABLE_CELL_CLASS = 'px-3 py-10 text-center text-[12.5px] text-[#8b8fa3]';

function TableHead({ columns }: { columns: readonly string[] }) {
  return (
    <thead className={TABLE_HEADER_CLASS}>
      <tr>
        {columns.map((column) => (
          <th key={column} className={TABLE_HEAD_CLASS} data-qft-column={column}>
            {column}
          </th>
        ))}
      </tr>
    </thead>
  );
}

function EmptyRow({
  colSpan,
  text,
  kind,
}: {
  colSpan: number;
  text: string;
  kind: 'no-tenant' | 'empty';
}) {
  return (
    <tr>
      <td colSpan={colSpan} className={TABLE_CELL_CLASS} data-qft-empty={kind}>
        {text}
      </td>
    </tr>
  );
}

function PendingRow({ colSpan, total }: { colSpan: number; total: number }) {
  return (
    <tr>
      <td colSpan={colSpan} className={TABLE_CELL_CLASS} data-qft-pending="true">
        已采集到 {total} 条计数，明细字段待采集
      </td>
    </tr>
  );
}

function FinanceTable({
  columns,
  hasTenant,
  total,
  noTenantText,
  tableKey,
}: {
  columns: readonly string[];
  /** true=有租客，false=明确无租客，null=roomInfo/tenant 未就绪、无法判定。 */
  hasTenant: boolean | null;
  total: number;
  noTenantText: string;
  tableKey: string;
}) {
  return (
    <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
      <table className="mw-qft-table min-w-[1120px]" data-qft-finance-table={tableKey}>
        <TableHead columns={columns} />
        <tbody className="divide-y divide-[#edf1f7]">
          {hasTenant === false ? (
            <EmptyRow colSpan={columns.length} text={noTenantText} kind="no-tenant" />
          ) : total > 0 ? (
            <PendingRow colSpan={columns.length} total={total} />
          ) : (
            <EmptyRow colSpan={columns.length} text={QFT_FINANCE_EMPTY_TEXT} kind="empty" />
          )}
        </tbody>
      </table>
    </div>
  );
}

export function QftOtherPlansPanel({
  hasTenant,
  total,
}: {
  hasTenant: boolean | null;
  total: number;
}) {
  return (
    <div className="space-y-3" data-qft-finance-panel="other_plans">
      <FinanceTable
        columns={QFT_OTHER_PLAN_COLUMNS}
        hasTenant={hasTenant}
        total={total}
        noTenantText={QFT_NO_TENANT_OTHER_PLAN_TEXT}
        tableKey="other_plans"
      />
      <div className="rounded-[14px] border border-[#e5ebf3] bg-white" data-qft-pagination="other_plans">
        <QftPagination
          page={1}
          pageSize={10}
          total={hasTenant ? total : 0}
          onPageChange={() => undefined}
          onPageSizeChange={() => undefined}
        />
      </div>
    </div>
  );
}

const FINANCE_FILTER_LABELS = [
  '性质',
  '日期范围',
  '交易方式',
  '备注',
  '查看方式',
  '门牌号',
  '种类原因',
] as const;

const FINANCE_ACTIONS = [
  { key: 'search', label: '搜索' },
  { key: 'reset', label: '重置' },
  { key: 'expand', label: '全部展开' },
  { key: 'export', label: '导出汇总' },
] as const;

const INPUT_CLASS =
  'h-7 rounded-[6px] border border-[#dce4ec] bg-white px-2 text-[12px] text-[#526077] disabled:cursor-not-allowed disabled:bg-[#f7f9fc] disabled:text-[#8b8fa3]';

function FilterLabel({ label, hint }: { label: string; hint?: string }) {
  return (
    <span className="inline-flex items-center gap-1 text-[12px] text-[#526077]" data-qft-filter-label={label}>
      {label}
      {hint ? <span className="text-[11px] text-[#8b8fa3]">{hint}</span> : null}
    </span>
  );
}

function FinanceFilters() {
  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[14px] border border-[#e5ebf3] bg-[#fafcff] px-3 py-2.5"
      data-qft-finance-filters="true"
    >
      <label className="inline-flex items-center gap-1.5">
        <FilterLabel label="性质" />
        <select className={INPUT_CLASS} disabled title="待采集" defaultValue="全部" aria-label="性质">
          <option value="全部">全部</option>
          <option value="收入">收入</option>
          <option value="支出">支出</option>
        </select>
      </label>

      <div className="inline-flex items-center gap-1.5" data-qft-filter="日期范围">
        <FilterLabel label="日期范围" />
        <input type="date" className={INPUT_CLASS} disabled title="待采集" aria-label="日期范围开始" />
        <span className="text-[12px] text-[#8b8fa3]">至</span>
        <input type="date" className={INPUT_CLASS} disabled title="待采集" aria-label="日期范围结束" />
      </div>

      <label className="inline-flex items-center gap-1.5">
        <FilterLabel label="交易方式" />
        <select className={INPUT_CLASS} disabled title="待采集" defaultValue="" aria-label="交易方式">
          <option value="">请选择</option>
        </select>
      </label>

      <label className="inline-flex items-center gap-1.5">
        <FilterLabel label="备注" />
        <input type="text" className={INPUT_CLASS} disabled title="待采集" placeholder="请输入备注" aria-label="备注" />
      </label>

      <label className="inline-flex items-center gap-1.5">
        <FilterLabel label="查看方式" />
        <select className={INPUT_CLASS} disabled title="待采集" defaultValue="汇总" aria-label="查看方式">
          <option value="汇总">汇总</option>
          <option value="明细">明细</option>
        </select>
      </label>

      <label className="inline-flex items-center gap-1.5">
        <FilterLabel label="门牌号" hint="明细" />
        <input type="text" className={INPUT_CLASS} disabled title="待采集" placeholder="请输入门牌号" aria-label="门牌号" />
      </label>

      <label className="inline-flex items-center gap-1.5">
        <FilterLabel label="种类原因" />
        <input type="text" className={INPUT_CLASS} disabled title="待采集" placeholder="请选择种类原因" aria-label="种类原因" />
      </label>

      <div className="flex flex-wrap items-center gap-2">
        {FINANCE_ACTIONS.map((action) => (
          <button
            key={action.key}
            type="button"
            disabled
            title="待采集"
            data-qft-finance-action={action.key}
            className="mw-btn-secondary px-3 py-1 text-[12px] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {action.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function QftFinanceFlowsPanel({ total }: { total: number }) {
  return (
    <div className="space-y-3" data-qft-finance-panel="finance_flows">
      <FinanceFilters />
      <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
        <table className="mw-qft-table min-w-[1280px]" data-qft-finance-table="finance_flows">
          <TableHead columns={QFT_FINANCE_FLOW_COLUMNS} />
          <tbody className="divide-y divide-[#edf1f7]">
            {total > 0 ? (
              <PendingRow colSpan={QFT_FINANCE_FLOW_COLUMNS.length} total={total} />
            ) : (
              <EmptyRow colSpan={QFT_FINANCE_FLOW_COLUMNS.length} text={QFT_FINANCE_EMPTY_TEXT} kind="empty" />
            )}
          </tbody>
        </table>
      </div>
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-t border-[#edf1f7] pt-3 text-[12px] text-[#526077]"
        data-qft-finance-footer="true"
      >
        <span data-qft-finance-footer-item="实付">实付元</span>
        <span data-qft-finance-footer-item="余额">余额 0 元</span>
      </div>
    </div>
  );
}

export function QftArrearsPanel({
  hasTenant,
  total,
}: {
  hasTenant: boolean | null;
  total: number;
}) {
  return (
    <div className="space-y-3" data-qft-finance-panel="arrears">
      <FinanceTable
        columns={QFT_ARREARS_COLUMNS}
        hasTenant={hasTenant}
        total={total}
        noTenantText={QFT_NO_TENANT_ARREARS_TEXT}
        tableKey="arrears"
      />
    </div>
  );
}

export { FINANCE_FILTER_LABELS, FINANCE_ACTIONS };

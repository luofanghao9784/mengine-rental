'use client';

import React from 'react';
import { QftPagination } from '@/components/qft-pagination';

/**
 * 房间详情 · 退/换房、转租、续约记录 tab（batch-B 第 5 节已采）。
 *
 * 详情接口目前只返回 tabCounts，没有这三个 tab 的明细行，也没有逐列字段。
 * 因此这里只铺已采到的列头、空态与分页形态；有计数但无明细时明确显示
 * 「待采集」，不编列值、不发写请求、不改金额口径。
 */

export const QFT_CHECKOUT_EXCHANGE_COLUMNS = [
  '退房性质',
  '退房类型',
  '退房时间',
  '姓名',
  '出房价格',
  '合同开始',
  '合同结束',
  '应退金额',
  '应扣金额',
  '实退金额',
  '违约盈利',
  '退房审批',
  '电子退房单',
  '历史应收',
  '代缴记录',
  '其他操作',
] as const;

export const QFT_SUBLEASE_COLUMNS = [
  '转租时间',
  '转租类型',
  '转租性质',
  '原租客姓名',
  '原租金',
  '服务费',
  '经办人',
  '转租结算',
  '电子结算单',
  '历史应收',
  '其他操作',
] as const;

export const QFT_RENEWAL_COLUMNS = [
  '续约时间',
  '续前开始时间',
  '续后开始时间',
  '续后结束时间',
  '合同期限',
  '出房价格',
  '缴费方式',
  '历史应收',
  '登记人',
  '操作',
] as const;

export const QFT_LIFECYCLE_EMPTY_TEXT = '暂无数据';

/** 未采到请求与内部页的入口，统一保持待采集禁用。 */
export const QFT_CHECKOUT_EXCHANGE_PENDING_ENTRIES = ['电子退房单', '历史应收'] as const;
export const QFT_SUBLEASE_PENDING_ENTRIES = ['电子结算单', '历史应收'] as const;
export const QFT_RENEWAL_PENDING_ENTRIES = ['历史应收'] as const;

const TABLE_HEADER_CLASS = 'border-b border-[#edf1f7] bg-[#f7f9fc] text-[#526077]';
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

export function lifecyclePendingText(total: number) {
  return `已采集到 ${total} 条计数，明细字段待采集`;
}

function LifecycleTable({
  panelKey,
  columns,
  entries,
  total,
  minWidthClass,
}: {
  panelKey: 'checkout_exchange' | 'sublease' | 'renewal';
  columns: readonly string[];
  entries: readonly string[];
  total: number;
  minWidthClass: string;
}) {
  return (
    <div className="space-y-3" data-qft-lifecycle-panel={panelKey}>
      <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
        <table className={`mw-qft-table ${minWidthClass}`} data-qft-lifecycle-table={panelKey}>
          <TableHead columns={columns} />
          <tbody className="divide-y divide-[#edf1f7]">
            {total > 0 ? (
              <tr>
                <td colSpan={columns.length} className={TABLE_CELL_CLASS} data-qft-pending-cell="true">
                  <div data-qft-pending="true">{lifecyclePendingText(total)}</div>
                  <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                    {entries.map((entry) => (
                      <button
                        key={entry}
                        type="button"
                        disabled
                        title="待采集"
                        data-qft-lifecycle-entry={entry}
                        className="mw-btn-secondary px-3 py-1 text-[12px] disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {entry}
                      </button>
                    ))}
                  </div>
                </td>
              </tr>
            ) : (
              <tr>
                <td colSpan={columns.length} className={TABLE_CELL_CLASS} data-qft-empty="empty">
                  {QFT_LIFECYCLE_EMPTY_TEXT}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="rounded-[14px] border border-[#e5ebf3] bg-white" data-qft-pagination={panelKey}>
        <QftPagination
          page={1}
          pageSize={10}
          total={total}
          onPageChange={() => undefined}
          onPageSizeChange={() => undefined}
        />
      </div>
    </div>
  );
}

export function QftCheckoutExchangePanel({ total }: { total: number }) {
  return (
    <LifecycleTable
      panelKey="checkout_exchange"
      columns={QFT_CHECKOUT_EXCHANGE_COLUMNS}
      entries={QFT_CHECKOUT_EXCHANGE_PENDING_ENTRIES}
      total={total}
      minWidthClass="min-w-[1400px]"
    />
  );
}

export function QftSubleasePanel({ total }: { total: number }) {
  return (
    <LifecycleTable
      panelKey="sublease"
      columns={QFT_SUBLEASE_COLUMNS}
      entries={QFT_SUBLEASE_PENDING_ENTRIES}
      total={total}
      minWidthClass="min-w-[1120px]"
    />
  );
}

export function QftRenewalPanel({ total }: { total: number }) {
  return (
    <LifecycleTable
      panelKey="renewal"
      columns={QFT_RENEWAL_COLUMNS}
      entries={QFT_RENEWAL_PENDING_ENTRIES}
      total={total}
      minWidthClass="min-w-[1080px]"
    />
  );
}

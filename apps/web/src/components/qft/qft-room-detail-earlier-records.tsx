'use client';

import React from 'react';
import { Plus } from 'lucide-react';
import { CONTRACT_MEDIUM_LABELS } from '@/components/property/property-labels';
import { BILL_STATUS_BADGES, ROOM_FOLLOW_TYPE_LABELS } from '@/lib/labels';
import type { QftRoomDetailModalData } from './qft-room-detail-types';

/**
 * 房间详情 · 更早批次已实现的记录类 tab。
 *
 * 这些页签的添加入口与提交口径保持原样；本文件只按 batch-B 第 5 节校正只读展示的
 * 列头、行映射、空态、按钮与说明，不新增写库、不改已有添加/提交逻辑。
 */

export const QFT_FOLLOW_UP_COLUMNS = [
  '跟进时间',
  '跟进人',
  '跟进对象',
  '跟进事项',
  '备注内容',
  '跟进结果',
  '录音',
  '图片',
  '其他操作',
] as const;

export const QFT_DEPOSIT_COLUMNS = [
  '交定时间',
  '客户姓名',
  '定金金额',
  '定金有效期',
  '租赁期限',
  '业务员',
  '定金审核',
  '状态',
  '备注',
  '是否抵扣',
  '定金收条',
  '其他操作',
  '定金退款',
] as const;

export const QFT_MEMO_COLUMNS = [
  '登记时间',
  '备忘对象',
  '备忘内容',
  '登记人',
  '状态',
  '其他操作',
] as const;

export const QFT_CONTRACT_COLUMNS = [
  '合同种类',
  '合同类型',
  '对象',
  '客户姓名',
  '生成日期',
  '操作人',
  '签名',
  '发送状态',
  '其他操作',
] as const;

export const QFT_EARLIER_RECORDS_EMPTY_TEXT = '暂无数据';
export const QFT_CONTRACT_TIP =
  '功能说明： 本界面只显示当前租客的第一次签约的电子合同、续租电子合同以及电子交割单。前租客的电子合同需要在“退/换房记录”中查看。';
export const QFT_CONTRACT_PENDING_ENTRIES = ['创建交割单'] as const;

const TABLE_HEADER_CLASS = 'border-b border-[#edf1f7] bg-[#f7f9fc] text-[#526077]';
const TABLE_HEAD_CLASS = 'whitespace-nowrap px-3 py-2.5 text-left text-[12px] font-medium';
const TABLE_CELL_CLASS = 'px-3 py-10 text-center text-[12.5px] text-[#8b8fa3]';

function formatDateTime(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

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

function EmptyRow({ colSpan }: { colSpan: number }) {
  return (
    <tr>
      <td colSpan={colSpan} className={TABLE_CELL_CLASS} data-qft-earlier-empty="true">
        {QFT_EARLIER_RECORDS_EMPTY_TEXT}
      </td>
    </tr>
  );
}

function PendingActionButton({ label }: { label: string }) {
  return (
    <button
      type="button"
      disabled
      title="待采集"
      data-qft-earlier-action={label}
      className="mw-btn-secondary px-3 py-1 text-[12px] disabled:cursor-not-allowed disabled:opacity-60"
    >
      {label}
    </button>
  );
}

function PanelHeader({
  title,
  addLabel,
  onAdd,
}: {
  title: string;
  addLabel?: string;
  onAdd?: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-[14px] font-semibold text-[#191b2e]">{title}</h3>
      {addLabel && onAdd ? (
        <button
          type="button"
          onClick={onAdd}
          className="mw-btn-primary inline-flex items-center gap-1 px-3 py-1.5 text-[12px]"
        >
          <Plus className="h-3.5 w-3.5" />
          {addLabel}
        </button>
      ) : null}
    </div>
  );
}

export function QftFollowUpsPanel({
  rows,
  onAdd,
}: {
  rows: QftRoomDetailModalData['followUps'];
  onAdd?: () => void;
}) {
  return (
    <div className="space-y-3" data-qft-earlier-panel="follow_ups">
      <PanelHeader title="跟进记录" addLabel="添加跟进" onAdd={onAdd} />
      <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
        <table className="mw-qft-table min-w-[1040px]" data-qft-earlier-table="follow_ups">
          <TableHead columns={QFT_FOLLOW_UP_COLUMNS} />
          <tbody className="divide-y divide-[#edf1f7]">
            {rows.length === 0 ? (
              <EmptyRow colSpan={QFT_FOLLOW_UP_COLUMNS.length} />
            ) : (
              rows.map((row) => (
                <tr key={row.id} className="text-[12px] hover:bg-[#fafcff]">
                  <td className="whitespace-nowrap px-3 py-2.5 font-mono">{formatDateTime(row.followedAt)}</td>
                  <td className="px-3 py-2.5">{row.followerName}</td>
                  <td className="px-3 py-2.5">{row.followTarget}</td>
                  <td className="px-3 py-2.5">{ROOM_FOLLOW_TYPE_LABELS[row.followMatter] || row.followMatter}</td>
                  <td className="max-w-[200px] px-3 py-2.5">{row.remark}</td>
                  <td className="px-3 py-2.5">{row.followResult}</td>
                  <td className="px-3 py-2.5">{row.audio}</td>
                  <td className="px-3 py-2.5">{row.image}</td>
                  <td className="px-3 py-2.5 text-[#8b8fa3]">—</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function QftDepositsPanel({
  rows,
  onAdd,
}: {
  rows: QftRoomDetailModalData['depositBills'];
  onAdd: () => void;
}) {
  return (
    <div className="space-y-3" data-qft-earlier-panel="deposits">
      <PanelHeader title={`定金记录 (${rows.length})`} addLabel="添加定金" onAdd={onAdd} />
      <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
        <table className="mw-qft-table min-w-[1480px]" data-qft-earlier-table="deposits">
          <TableHead columns={QFT_DEPOSIT_COLUMNS} />
          <tbody className="divide-y divide-[#edf1f7]">
            {rows.length === 0 ? (
              <EmptyRow colSpan={QFT_DEPOSIT_COLUMNS.length} />
            ) : (
              rows.map((b) => {
                const st = BILL_STATUS_BADGES[b.billStatus];
                const isRefund = b.tradeDirection === 'PAYABLE';
                const depositAmount = b.receivableAmount === '***' ? '¥***' : `¥${b.receivableAmount}`;
                return (
                  <tr key={b.id} className="text-[12px] hover:bg-[#fafcff]">
                    <td className="whitespace-nowrap px-3 py-2.5 font-mono">{b.tradeDate}</td>
                    <td className="px-3 py-2.5">{b.counterpartyName}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">{depositAmount}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 font-mono">{b.billTerm || '—'}</td>
                    <td className="px-3 py-2.5 text-[#8b8fa3]">—</td>
                    <td className="px-3 py-2.5 text-[#8b8fa3]">—</td>
                    <td className="px-3 py-2.5 text-[#8b8fa3]">—</td>
                    <td className="px-3 py-2.5">
                      <span className={st?.className || ''}>{st?.label || b.billStatus}</span>
                    </td>
                    <td className="px-3 py-2.5">{b.itemSummary || (isRefund ? '退定金' : '定金')}</td>
                    <td className="px-3 py-2.5 text-[#8b8fa3]">—</td>
                    <td className="px-3 py-2.5 text-[#8b8fa3]">—</td>
                    <td className="px-3 py-2.5 text-[#8b8fa3]">—</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-[#216c54]">
                      {isRefund ? `¥${b.realAmount}` : '—'}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function QftMemosPanel({
  rows,
  onAdd,
}: {
  rows: QftRoomDetailModalData['memos'];
  onAdd?: () => void;
}) {
  return (
    <div className="space-y-3" data-qft-earlier-panel="memos">
      <PanelHeader title="备忘提醒" addLabel="添加备忘" onAdd={onAdd} />
      <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
        <table className="mw-qft-table" data-qft-earlier-table="memos">
          <TableHead columns={QFT_MEMO_COLUMNS} />
          <tbody className="divide-y divide-[#edf1f7]">
            {rows.length === 0 ? (
              <EmptyRow colSpan={QFT_MEMO_COLUMNS.length} />
            ) : (
              rows.map((m) => (
                <tr key={m.id} className="text-[12px] hover:bg-[#fafcff]">
                  <td className="whitespace-nowrap px-3 py-2.5 font-mono">{formatDateTime(m.registeredAt)}</td>
                  <td className="px-3 py-2.5">{m.memoTarget}</td>
                  <td className="px-3 py-2.5">{m.memoContent}</td>
                  <td className="px-3 py-2.5">{m.registrarName}</td>
                  <td className="px-3 py-2.5">{m.status}</td>
                  <td className="px-3 py-2.5 text-[#8b8fa3]">—</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function QftContractsPanel({ rows }: { rows: QftRoomDetailModalData['contracts'] }) {
  return (
    <div className="space-y-3" data-qft-earlier-panel="contracts">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[14px] font-semibold text-[#191b2e]">电子合同档案 ({rows.length})</h3>
        {QFT_CONTRACT_PENDING_ENTRIES.map((entry) => (
          <PendingActionButton key={entry} label={entry} />
        ))}
      </div>
      <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
        <table className="mw-qft-table min-w-[1160px]" data-qft-earlier-table="contracts">
          <TableHead columns={QFT_CONTRACT_COLUMNS} />
          <tbody className="divide-y divide-[#edf1f7]">
            {rows.length === 0 ? (
              <EmptyRow colSpan={QFT_CONTRACT_COLUMNS.length} />
            ) : (
              rows.map((c) => (
                <tr key={c.id} className="text-[12px] hover:bg-[#fafcff]">
                  <td className="px-3 py-2.5 text-[#8b8fa3]">—</td>
                  <td className="px-3 py-2.5">
                    {CONTRACT_MEDIUM_LABELS[c.contractType as keyof typeof CONTRACT_MEDIUM_LABELS]
                      || c.contractType
                      || c.contractNature}
                  </td>
                  <td className="px-3 py-2.5">{c.rentType === 'TENANT_RECEIVABLE' ? '租客' : '—'}</td>
                  <td className="px-3 py-2.5">
                    <span className="font-medium">{c.counterpartyName}</span>
                    {c.counterpartyPhoneMasked ? (
                      <span className="ml-1 text-[11px] text-[#8b8fa3]">{c.counterpartyPhoneMasked}</span>
                    ) : null}
                  </td>
                  <td className="px-3 py-2.5 text-[#8b8fa3]">—</td>
                  <td className="px-3 py-2.5 text-[#8b8fa3]">—</td>
                  <td className="px-3 py-2.5">{c.signStatus || '—'}</td>
                  <td className="px-3 py-2.5 text-[#8b8fa3]">—</td>
                  <td className="px-3 py-2.5 text-[#8b8fa3]">—</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <p className="text-[12px] leading-5 text-[#526077]" data-qft-contract-tip="true">
        {QFT_CONTRACT_TIP}
      </p>
    </div>
  );
}

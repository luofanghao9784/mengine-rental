'use client';

import React, { useState } from 'react';
import { IotRoomMeterLink } from '@/components/iot/iot-room-meter-link';
import { QftPagination } from '@/components/qft-pagination';
import { CleaningRegisterDialog, VacantRepairDialog } from '@/components/work-orders/work-order-create-forms';

/**
 * 房间详情 · 维修/保洁/代金券/修改/带看/水电记录 tab（batch-B 第 5 节已采）。
 *
 * 详情接口目前只返回 tabCounts，没有这些 tab 的明细行，也没有逐列字段。
 * 因此这里只铺已采到的列头、筛选、说明、底栏、空态与分页形态；有计数但无明细时
 * 明确显示「待采集」，不编列值、不发写请求、不改金额口径。
 */

export const QFT_REPAIR_COLUMNS = [
  '维修编号',
  '报修时间',
  '登记人',
  '报修物品',
  '报修事件',
  '责任归属',
  '客户期望时间',
  '是否允许直接进门',
  '客户电话',
  '维修人',
  '派单人',
  '派单时间',
  '工单管家',
  '领取任务',
  '进展',
  '完成确认',
  '回访',
  '其他操作',
] as const;

export const QFT_CLEANING_COLUMNS = [
  '保洁编号',
  '登记时间',
  '登记人',
  '期望时间',
  '保洁类型',
  '保洁详情',
  '责任归属',
  '是否允许直接进门',
  '客户电话',
  '保洁人员',
  '派单人',
  '派单时间',
  '工单管家',
  '领取任务',
  '进展',
  '回访',
  '操作',
] as const;

export const QFT_COUPON_COLUMNS = [
  '租客姓名',
  '名称',
  '有效期',
  '生效日期',
  '面值',
  '发放人',
  '发放时间',
  '备注',
  '审核',
  '状态',
  '其他操作',
] as const;

export const QFT_AUDIT_LOG_COLUMNS = [
  '操作时间',
  '操作对象',
  '操作类型',
  '操作内容',
  '操作人',
  '操作设备',
] as const;

export const QFT_VIEWING_COLUMNS = [
  '业务员',
  '客户姓氏',
  '联系电话',
  '带看反馈',
  '跟进说明',
  '定位地址',
  '定位状态',
  '定位拍照',
  '数据来源',
  '带看时间',
] as const;

export const QFT_METER_COLUMNS = [
  '创建时间',
  '应收时间',
  '性质',
  '收支项目',
  '缴费时间',
  '起数',
  '止数',
  '金额（元）',
  '经办人',
  '备注',
  '其他操作',
] as const;

export const QFT_RECORDS_EMPTY_TEXT = '暂无数据';
export const QFT_COUPON_NO_TENANT_TEXT = '该房间没有租客，无法添加代金券！';
export const QFT_VIEWING_TIP =
  '功能说明：带看功能主要用于有的公司领导需要看每套房子在空置时累计被人看了多少次房，未成交原因是什么，对公司精细化管理非常有用，带看只能在手机APP端房间租客界面或储备客源的跟进界面进行添加。';
export const QFT_METER_FOOTER_ITEMS = [
  '总预存：0.00元',
  '总支出：0.00元',
  '余额：0元',
] as const;

/** 房间详情已接通的维修/保洁登记入口（batch-E 9.4 补采）。 */
export const QFT_REPAIR_ENTRY_LABELS = ['空置维修'] as const;
export const QFT_CLEANING_ENTRY_LABELS = ['登记保洁'] as const;
/** 仍未采到表单/内部页的入口，统一保持待采集禁用。 */
export const QFT_VIEWING_PENDING_ENTRIES = ['当前空置带看分析'] as const;

export const QFT_AUDIT_FILTER_LABELS = ['操作类型', '时间段'] as const;
export const QFT_AUDIT_ACTIONS = ['搜索', '重置'] as const;

const TABLE_HEADER_CLASS = 'border-b border-[#edf1f7] bg-[#f7f9fc] text-[#526077]';
const TABLE_HEAD_CLASS = 'whitespace-nowrap px-3 py-2.5 text-left text-[12px] font-medium';
const TABLE_CELL_CLASS = 'px-3 py-10 text-center text-[12.5px] text-[#8b8fa3]';
const INPUT_CLASS =
  'h-7 rounded-[6px] border border-[#dce4ec] bg-white px-2 text-[12px] text-[#526077] disabled:cursor-not-allowed disabled:bg-[#f7f9fc] disabled:text-[#8b8fa3]';

export function recordsPendingText(total: number) {
  return `已采集到 ${total} 条计数，明细字段待采集`;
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
        {recordsPendingText(total)}
      </td>
    </tr>
  );
}

function PendingActionButton({ label, actionKey }: { label: string; actionKey: string }) {
  return (
    <button
      type="button"
      disabled
      title="待采集"
      data-qft-records-action={actionKey}
      className="mw-btn-secondary px-3 py-1 text-[12px] disabled:cursor-not-allowed disabled:opacity-60"
    >
      {label}
    </button>
  );
}

function RecordsTable({
  panelKey,
  columns,
  total,
  hasTenant,
  noTenantText,
  minWidthClass,
}: {
  panelKey: string;
  columns: readonly string[];
  total: number;
  /** true=有租客，false=明确无租客，null=roomInfo/tenant 未就绪、无法判定。 */
  hasTenant?: boolean | null;
  noTenantText?: string;
  minWidthClass: string;
}) {
  return (
    <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
      <table className={`mw-qft-table ${minWidthClass}`} data-qft-records-table={panelKey}>
        <TableHead columns={columns} />
        <tbody className="divide-y divide-[#edf1f7]">
          {hasTenant === false && noTenantText ? (
            <EmptyRow colSpan={columns.length} text={noTenantText} kind="no-tenant" />
          ) : total > 0 ? (
            <PendingRow colSpan={columns.length} total={total} />
          ) : (
            <EmptyRow colSpan={columns.length} text={QFT_RECORDS_EMPTY_TEXT} kind="empty" />
          )}
        </tbody>
      </table>
    </div>
  );
}

function RecordsPagination({
  panelKey,
  total,
}: {
  panelKey: string;
  total: number;
}) {
  return (
    <div className="rounded-[14px] border border-[#e5ebf3] bg-white" data-qft-pagination={panelKey}>
      <QftPagination
        page={1}
        pageSize={10}
        total={total}
        onPageChange={() => undefined}
        onPageSizeChange={() => undefined}
      />
    </div>
  );
}

function EntryButton({ label, actionKey, onClick }: { label: string; actionKey: string; onClick: () => void }) {
  return (
    <button
      type="button"
      data-qft-records-action={actionKey}
      onClick={onClick}
      className="mw-btn-secondary px-3 py-1 text-[12px]"
    >
      {label}
    </button>
  );
}

export function QftRepairsPanel({
  total,
  roomId,
  storeId,
  canManage = true,
  onCreated,
}: {
  total: number;
  roomId: string;
  storeId?: string;
  canManage?: boolean;
  onCreated?: () => void;
}) {
  const [formOpen, setFormOpen] = useState(false);
  return (
    <div className="space-y-3" data-qft-records-panel="repairs">
      <div className="flex justify-end">
        {canManage
          ? QFT_REPAIR_ENTRY_LABELS.map((entry) => (
              <EntryButton key={entry} label={entry} actionKey={entry} onClick={() => setFormOpen(true)} />
            ))
          : null}
      </div>
      <RecordsTable
        panelKey="repairs"
        columns={QFT_REPAIR_COLUMNS}
        total={total}
        minWidthClass="min-w-[1500px]"
      />
      <RecordsPagination panelKey="repairs" total={total} />
      {formOpen && (
        <VacantRepairDialog
          roomId={roomId}
          storeId={storeId ?? ''}
          onClose={() => setFormOpen(false)}
          onCreated={() => {
            onCreated?.();
          }}
        />
      )}
    </div>
  );
}

export function QftCleaningsPanel({
  total,
  roomId,
  storeId,
  canManage = true,
  onCreated,
}: {
  total: number;
  roomId: string;
  storeId?: string;
  canManage?: boolean;
  onCreated?: () => void;
}) {
  const [formOpen, setFormOpen] = useState(false);
  return (
    <div className="space-y-3" data-qft-records-panel="cleanings">
      <div className="flex justify-end">
        {canManage
          ? QFT_CLEANING_ENTRY_LABELS.map((entry) => (
              <EntryButton key={entry} label={entry} actionKey={entry} onClick={() => setFormOpen(true)} />
            ))
          : null}
      </div>
      <RecordsTable
        panelKey="cleanings"
        columns={QFT_CLEANING_COLUMNS}
        total={total}
        minWidthClass="min-w-[1420px]"
      />
      <RecordsPagination panelKey="cleanings" total={total} />
      {formOpen && (
        <CleaningRegisterDialog
          roomId={roomId}
          storeId={storeId ?? ''}
          onClose={() => setFormOpen(false)}
          onCreated={() => {
            onCreated?.();
          }}
        />
      )}
    </div>
  );
}

export function QftCouponsPanel({
  hasTenant,
  total,
}: {
  hasTenant: boolean | null;
  total: number;
}) {
  return (
    <div className="space-y-3" data-qft-records-panel="coupons">
      <RecordsTable
        panelKey="coupons"
        columns={QFT_COUPON_COLUMNS}
        hasTenant={hasTenant}
        noTenantText={QFT_COUPON_NO_TENANT_TEXT}
        total={total}
        minWidthClass="min-w-[980px]"
      />
      <RecordsPagination panelKey="coupons" total={hasTenant === false ? 0 : total} />
    </div>
  );
}

function AuditLogFilters() {
  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[14px] border border-[#e5ebf3] bg-[#fafcff] px-3 py-2.5"
      data-qft-records-filters="audit_logs"
    >
      <label className="inline-flex items-center gap-1.5">
        <span className="text-[12px] text-[#526077]" data-qft-filter-label="操作类型">
          操作类型
        </span>
        <select className={INPUT_CLASS} disabled title="待采集" defaultValue="" aria-label="操作类型">
          <option value="">请选择</option>
        </select>
      </label>

      <div className="inline-flex items-center gap-1.5" data-qft-filter="时间段">
        <span className="text-[12px] text-[#526077]" data-qft-filter-label="时间段">
          时间段
        </span>
        <input type="date" className={INPUT_CLASS} disabled title="待采集" aria-label="时间段开始" />
        <span className="text-[12px] text-[#8b8fa3]">至</span>
        <input type="date" className={INPUT_CLASS} disabled title="待采集" aria-label="时间段结束" />
      </div>

      {QFT_AUDIT_ACTIONS.map((action) => (
        <PendingActionButton key={action} label={action} actionKey={action} />
      ))}
    </div>
  );
}

export function QftAuditLogsPanel({ total }: { total: number }) {
  return (
    <div className="space-y-3" data-qft-records-panel="audit_logs">
      <AuditLogFilters />
      <RecordsTable
        panelKey="audit_logs"
        columns={QFT_AUDIT_LOG_COLUMNS}
        total={total}
        minWidthClass="min-w-[960px]"
      />
      <RecordsPagination panelKey="audit_logs" total={total} />
    </div>
  );
}

export function QftViewingsPanel({ total }: { total: number }) {
  return (
    <div className="space-y-3" data-qft-records-panel="viewings">
      <div className="flex justify-end">
        {QFT_VIEWING_PENDING_ENTRIES.map((entry) => (
          <PendingActionButton key={entry} label={entry} actionKey={entry} />
        ))}
      </div>
      <RecordsTable
        panelKey="viewings"
        columns={QFT_VIEWING_COLUMNS}
        total={total}
        minWidthClass="min-w-[1240px]"
      />
      <p className="text-[12px] leading-5 text-[#526077]" data-qft-viewing-tip="true">
        {QFT_VIEWING_TIP}
      </p>
      <RecordsPagination panelKey="viewings" total={total} />
    </div>
  );
}

export function QftMetersPanel({
  total,
  roomId,
  devices,
}: {
  total: number;
  roomId: string;
  devices: readonly { deviceType: string }[];
}) {
  return (
    <div className="space-y-3" data-qft-records-panel="meters">
      <section className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[14px] font-semibold text-[#191b2e]">水电抄表与充值流水 ({total})</h3>
        <IotRoomMeterLink roomId={roomId} devices={devices} />
      </section>
      <RecordsTable
        panelKey="meters"
        columns={QFT_METER_COLUMNS}
        total={total}
        minWidthClass="min-w-[1120px]"
      />
      <div
        className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-[#edf1f7] pt-3 text-[12px] text-[#526077]"
        data-qft-meter-footer="true"
      >
        {QFT_METER_FOOTER_ITEMS.map((item) => (
          <span key={item} data-qft-meter-footer-item={item}>
            {item}
          </span>
        ))}
      </div>
      <RecordsPagination panelKey="meters" total={total} />
    </div>
  );
}

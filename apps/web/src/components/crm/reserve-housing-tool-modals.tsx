'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import {
  RESERVE_HOUSING_LIST_CUSTOMIZE_COLUMNS,
  RESERVE_HOUSING_LIST_CUSTOMIZE_PROMPT,
  RESERVE_HOUSING_OPERATION_LOG_COLUMNS,
  RESERVE_HOUSING_USER_GUIDE_CORE,
  RESERVE_HOUSING_USER_GUIDE_INTRO,
  RESERVE_HOUSING_USER_GUIDE_TITLE,
  type ReserveHousingListCustomizeKey,
} from './reserve-housing-columns';

export function ReserveHousingListCustomizeModal({
  open,
  selectedKeys,
  onSave,
  onClose,
}: {
  open: boolean;
  selectedKeys: ReserveHousingListCustomizeKey[];
  onSave: (next: ReserveHousingListCustomizeKey[]) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<ReserveHousingListCustomizeKey[]>(selectedKeys);

  useEffect(() => {
    if (open) setDraft(selectedKeys);
  }, [open, selectedKeys]);

  if (!open) return null;

  const toggle = (key: ReserveHousingListCustomizeKey) => {
    setDraft((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <div
        role="dialog"
        aria-label="列表自定义"
        className="w-full max-w-md space-y-3 rounded-[16px] bg-white p-5 text-[12.5px] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[#edf1f7] pb-2">
          <h3 className="text-[15px] font-semibold text-[#191b2e]">列表自定义</h3>
          <button
            type="button"
            aria-label="关闭列表自定义"
            onClick={onClose}
            className="rounded p-1 text-[#8b8fa3] hover:bg-[#f3f6fa]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="leading-5 text-[#647189]">{RESERVE_HOUSING_LIST_CUSTOMIZE_PROMPT}</p>
        <div className="grid grid-cols-2 gap-x-4 gap-y-2">
          {RESERVE_HOUSING_LIST_CUSTOMIZE_COLUMNS.map((column) => (
            <label key={column.key} className="inline-flex items-center gap-2 text-[#4f5368]">
              <input
                type="checkbox"
                aria-label={`列表自定义 ${column.label}`}
                checked={draft.includes(column.key)}
                onChange={() => toggle(column.key)}
              />
              {column.label}
            </label>
          ))}
        </div>
        <div className="flex justify-end gap-2 border-t border-[#edf1f7] pt-3">
          <button type="button" onClick={onClose} className="mw-btn-secondary px-3.5 py-2 text-[12px]">
            关闭
          </button>
          <button
            type="button"
            onClick={() => onSave(draft)}
            className="mw-btn-primary px-4 py-2 text-[12px]"
          >
            保存
          </button>
        </div>
      </div>
    </div>
  );
}

export function ReserveHousingUserGuideModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <div
        role="dialog"
        aria-label={RESERVE_HOUSING_USER_GUIDE_TITLE}
        className="w-full max-w-2xl space-y-3 rounded-[16px] bg-white p-5 text-[12.5px] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[#edf1f7] pb-2">
          <h3 className="text-[15px] font-semibold text-[#191b2e]">{RESERVE_HOUSING_USER_GUIDE_TITLE}</h3>
          <button
            type="button"
            aria-label="关闭功能说明"
            onClick={onClose}
            className="rounded p-1 text-[#8b8fa3] hover:bg-[#f3f6fa]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="leading-6 text-[#4f5368]">{RESERVE_HOUSING_USER_GUIDE_INTRO}</p>
        <ol className="space-y-2">
          {RESERVE_HOUSING_USER_GUIDE_CORE.map((item) => (
            <li key={item} className="leading-6 text-[#4f5368]">
              {item}
            </li>
          ))}
        </ol>
        <div className="flex justify-end border-t border-[#edf1f7] pt-3">
          <button type="button" onClick={onClose} className="mw-btn-secondary px-4 py-2 text-[12px]">
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}

export interface ReserveHousingOperationLogRowLike {
  id: string;
  actionCode: string;
  entityType: string;
  entityId: string;
  operatorName: string;
  operatedAt: string;
  summary: string | null;
}

/**
 * 操作日志（batch-E 9.1）：筛选、列头与空态「暂无数据」按原文。
 * 店面 / 物业地址 / 门牌号 / 操作终端接口暂无落库字段，显示「—」而不编数据。
 */
export function ReserveHousingOperationLogModal({
  open,
  logs,
  total,
  stores,
  propertyOptions,
  onSearch,
  onClose,
}: {
  open: boolean;
  logs: ReserveHousingOperationLogRowLike[];
  total?: number;
  stores: Array<{ id: string; storeName: string }>;
  propertyOptions: string[];
  onSearch: (filters: {
    storeId: string;
    propertyAddress: string;
    doorNumber: string;
    operatedFrom: string;
    operatedTo: string;
    action: string;
  }) => void;
  onClose: () => void;
}) {
  const [filters, setFilters] = useState({
    action: '',
    storeId: '',
    propertyAddress: '',
    operatedFrom: '',
    operatedTo: '',
    doorNumber: '',
  });

  // 从工具栏重新打开时，父组件不带筛选重新请求；控件必须同步清空，避免显示门店却拿到其他门店日志。
  useEffect(() => {
    if (!open) return;
    setFilters({
      action: '',
      storeId: '',
      propertyAddress: '',
      operatedFrom: '',
      operatedTo: '',
      doorNumber: '',
    });
  }, [open]);

  const rows = useMemo(() => logs, [logs]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <div
        role="dialog"
        aria-label="操作日志"
        className="flex max-h-[86vh] w-full max-w-4xl flex-col space-y-3 rounded-[16px] bg-white p-5 text-[12px] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[#edf1f7] pb-2">
          <h3 className="text-[15px] font-semibold text-[#191b2e]">操作日志</h3>
          <button
            type="button"
            aria-label="关闭操作日志"
            onClick={onClose}
            className="rounded p-1 text-[#8b8fa3] hover:bg-[#f3f6fa]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <span className="text-[#647189]">操作功能：</span>
            <MwSelect
              aria-label="操作日志操作功能"
              size="xs"
              value={filters.action}
              onChange={(e) => setFilters({ ...filters, action: e.target.value })}
              className="min-w-[120px]"
            >
              <option value="">查看/操作</option>
            </MwSelect>
          </div>
          <div className="flex items-center gap-1">
            <span className="text-[#647189]">店面：</span>
            <MwSelect
              aria-label="操作日志店面"
              size="xs"
              value={filters.storeId}
              onChange={(e) => setFilters({ ...filters, storeId: e.target.value })}
              className="min-w-[120px]"
            >
              <option value="">全部店面</option>
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.storeName}
                </option>
              ))}
            </MwSelect>
          </div>
          <div className="flex items-center gap-1">
            <span className="text-[#647189]">物业地址：</span>
            <MwSelect
              aria-label="操作日志物业地址"
              size="xs"
              value={filters.propertyAddress}
              onChange={(e) => setFilters({ ...filters, propertyAddress: e.target.value })}
              className="min-w-[140px]"
            >
              <option value="">全部</option>
              {propertyOptions.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </MwSelect>
          </div>
          <div className="flex items-center gap-1">
            <span className="text-[#647189]">操作时间：</span>
            <input
              type="date"
              aria-label="操作时间起"
              value={filters.operatedFrom}
              onChange={(e) => setFilters({ ...filters, operatedFrom: e.target.value })}
              className="h-[28px] rounded-[6px] border border-[#dce4ec] px-2 text-[12px]"
            />
            <span>至</span>
            <input
              type="date"
              aria-label="操作时间止"
              value={filters.operatedTo}
              onChange={(e) => setFilters({ ...filters, operatedTo: e.target.value })}
              className="h-[28px] rounded-[6px] border border-[#dce4ec] px-2 text-[12px]"
            />
          </div>
          <div className="flex items-center gap-1">
            <span className="text-[#647189]">门牌号：</span>
            <input
              aria-label="操作日志门牌号"
              value={filters.doorNumber}
              onChange={(e) => setFilters({ ...filters, doorNumber: e.target.value })}
              className="h-[28px] w-24 rounded-[6px] border border-[#dce4ec] px-2 text-[12px]"
            />
          </div>
          <button
            type="button"
            onClick={() => onSearch(filters)}
            className="mw-btn-secondary inline-flex h-[28px] items-center px-2.5 text-[12px]"
          >
            搜索
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-auto">
          <table className="w-full text-[11.5px]">
            <thead>
              <tr className="text-[#8b8fa3]">
                {RESERVE_HOUSING_OPERATION_LOG_COLUMNS.map((label) => (
                  <th key={label} className="whitespace-nowrap px-2 py-1 text-left font-normal">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={RESERVE_HOUSING_OPERATION_LOG_COLUMNS.length} className="px-3 py-10 text-center text-[#8b8fa3]">
                    暂无数据
                  </td>
                </tr>
              ) : (
                rows.map((log) => (
                  <tr key={log.id} className="border-t border-[#eef2f7]">
                    <td className="px-2 py-1 text-[#4f5368]">—</td>
                    <td className="px-2 py-1 text-[#4f5368]">—</td>
                    <td className="px-2 py-1 text-[#4f5368]">—</td>
                    <td className="whitespace-nowrap px-2 py-1 font-mono text-[#647189]">
                      {log.operatedAt.slice(0, 16).replace('T', ' ')}
                    </td>
                    <td className="px-2 py-1 text-[#4f5368]">待采集</td>
                    <td className="px-2 py-1 text-[#4f5368]">{log.actionCode}</td>
                    <td className="px-2 py-1 text-[#191b2e]">{log.operatorName}</td>
                    <td className="max-w-[240px] truncate px-2 py-1 text-[#4f5368]" title={log.summary ?? ''}>
                      {log.summary || '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between border-t border-[#edf1f7] pt-3">
          <span className="text-[11px] text-[#8b8fa3]" data-testid="operation-log-page-summary">
            第 1 页/共 {total ?? rows.length} 条
          </span>
          <button type="button" onClick={onClose} className="mw-btn-secondary px-4 py-2 text-[12px]">
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}

'use client';

import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MwSelect, type MwSelectOption } from '@/components/mw-select';
import { useAuth } from '@/components/auth-provider';
import { apiRequest } from '@/lib/api';
import { BUSINESS_TYPE_LABELS, IOT_PAY_MODEL_LABELS } from '@/lib/labels';

export const HARDWARE_TABS = [
  { code: 'SMART_LOCK', label: '门锁' },
  { code: 'ELECTRICITY_METER', label: '电表' },
  { code: 'COLD_WATER_METER', label: '冷水表' },
  { code: 'HOT_WATER_METER', label: '热水表' },
  { code: 'GATEWAY_COLLECTOR', label: '采集器' },
] as const;

export type HardwareTabCode = (typeof HARDWARE_TABS)[number]['code'];

/** 门锁电量预警百分比。待与全房通核对。筛选沿用 lowBatteryFlag，这里保持空。 */
export const LOCK_LOW_BATTERY_THRESHOLD_PENDING: null = null;

/** 电表「单表配置」选项。待与全房通核对，先不猜下拉项。 */
export const METER_SINGLE_TABLE_CONFIG_OPTIONS: readonly string[] = [];

/**
 * 低电量 / 低水量沿用改前汇总：预付费且剩余量不超过 20。
 * 待与全房通核对，页面只展示接口算好的药丸计数。
 */
export const LOW_SURPLUS_QUANTITY_MAX_PENDING_REVIEW = 20;

export interface IotDeviceRow {
  id: string;
  deviceType: string;
  brandNo: string;
  brandName: string;
  deviceSerialNo: string;
  deviceName: string | null;
  storeName: string | null;
  roomLabel: string;
  businessType: string | null;
  onlineState: number;
  relayState: number | null;
  batteryPct: number | null;
  lowBatteryFlag: boolean;
  payModel: 'PREPAID' | 'POSTPAID' | null;
  unitPrice: string | null;
  surplusQuantity: string | null;
  unpaidQuantity: string | null;
  linkedDeviceCount: number | null;
  butlerName: string | null;
  lastSyncedAt: string | null;
}

export interface IotSummary {
  total: number;
  onlineTotal: number;
  offlineTotal: number;
  onTotal: number;
  offTotal: number;
  lowBatteryTotal: number;
  lowSurplusTotal: number;
  linkedTotal: number;
  unlinkedTotal: number;
}

export interface IotUnifiedPayload {
  items: IotDeviceRow[];
  summary: IotSummary;
  pagination: { page: number; pageSize: number; total: number };
}

export interface IotBrand {
  brandNo: string;
  brandName: string;
}

interface VendorOption {
  id: string;
  brandName: string;
  accountAlias: string;
}

interface RoomOption {
  id: string;
  housingId: string;
  storeId: string;
  communityName?: string | null;
  doorNumber?: string | null;
  roomNumber?: string | null;
}

export interface IotColumn {
  key: string;
  label: string;
  sortable?: boolean;
}

export function businessTypeLabel(value: string | null): string {
  if (!value) return '—';
  return BUSINESS_TYPE_LABELS[value] ?? value;
}

export function payModelLabel(value: string | null): string {
  if (!value) return '—';
  return IOT_PAY_MODEL_LABELS[value] ?? value;
}

export function onlineLabel(onlineState: number): string {
  return onlineState === 1 ? '在线' : '离线';
}

export function rateText(value: string | null): string {
  return value ?? '—';
}

export function lowSurplusHint(): string {
  return `低电量与低水量沿用预付费剩余量不超过 ${LOW_SURPLUS_QUANTITY_MAX_PENDING_REVIEW}，待与全房通核对`;
}

export function useIotBrands() {
  const { profile } = useAuth();
  return useQuery({
    queryKey: ['iot-brands', profile?.companyId],
    enabled: Boolean(profile),
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async () => (await apiRequest<IotBrand[]>('/api/v1/iot/brands')).data,
  });
}

export function useIotUnified(deviceType: string, params: Record<string, string | undefined>, enabled = true) {
  const { profile } = useAuth();
  const search = new URLSearchParams();
  const entries = Object.entries(params).filter((entry): entry is [string, string] => Boolean(entry[1]));
  entries.sort(([left], [right]) => left.localeCompare(right));
  for (const [key, value] of entries) search.set(key, value);
  const qs = search.toString();
  return useQuery({
    queryKey: ['iot-unified', profile?.companyId, deviceType, qs],
    enabled: Boolean(profile) && enabled,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async () =>
      (await apiRequest<IotUnifiedPayload>(`/api/v1/iot/unified/${deviceType}${qs ? `?${qs}` : ''}`)).data,
  });
}

export function useRefreshIotList() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: ['iot-unified'] });
}

export async function fetchIotExport(deviceType: string, params: Record<string, string | undefined>) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...params, export: '1' })) {
    if (value) search.set(key, value);
  }
  return (await apiRequest<IotUnifiedPayload>(`/api/v1/iot/unified/${deviceType}?${search.toString()}`)).data;
}

export async function downloadIotCsv(filename: string, header: string[], rows: string[][]) {
  const lines = [header, ...rows].map((cells) => cells.map(csvCell).join(','));
  const blob = new Blob([`\uFEFF${lines.join('\n')}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function csvCell(value: string): string {
  if (/[",\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export function FilterField({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label data-qft-filter={label} className="flex min-w-0 items-center gap-1.5 text-[12px] text-[#526077]">
      <span className="shrink-0">{label}</span>
      {children}
    </label>
  );
}

export function TextFilter({
  label,
  value,
  placeholder,
  onChange,
}: {
  label: string;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
}) {
  return (
    <FilterField label={label}>
      <input
        aria-label={label}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        className="mw-input w-36"
      />
    </FilterField>
  );
}

export function SelectFilter({
  label,
  value,
  options,
  disabled,
  placeholder,
  onChange,
}: {
  label: string;
  value: string;
  options: MwSelectOption[];
  disabled?: boolean;
  placeholder?: string;
  onChange?: (value: string) => void;
}) {
  return (
    <FilterField label={label}>
      <MwSelect
        aria-label={label}
        size="sm"
        value={value}
        options={options}
        disabled={disabled}
        placeholder={placeholder}
        onChange={(event) => onChange?.(event.target.value)}
      />
    </FilterField>
  );
}

export const BUSINESS_OPTIONS: MwSelectOption[] = [
  { value: '', label: '全部' },
  { value: 'WHOLE', label: '整租' },
  { value: 'JOINT', label: '合租' },
  { value: 'CENTRALIZED', label: '集中' },
];

export function brandOptions(brands: IotBrand[] | undefined, includeAll: boolean): MwSelectOption[] {
  const items = (brands ?? []).map((brand) => ({ value: brand.brandNo, label: brand.brandName }));
  return includeAll ? [{ value: '', label: '全部' }, ...items] : items;
}

export function IotNotice({ text }: { text: string }) {
  if (!text) return null;
  return (
    <p role="status" className="mx-4 mt-3 rounded-[8px] border border-[#f3d9a8] bg-[#fef7ec] px-3 py-2 text-[12px] text-[#9a5b10]">
      {text}
    </p>
  );
}

export function IotDataTable({
  columns,
  rows,
  loading,
  showCheckbox,
  selectedIds,
  onToggle,
  onToggleAll,
  sortOrder,
  onSortBattery,
  renderCell,
}: {
  columns: IotColumn[];
  rows: IotDeviceRow[];
  loading: boolean;
  showCheckbox: boolean;
  selectedIds: string[];
  onToggle: (id: string, checked: boolean) => void;
  onToggleAll: (checked: boolean) => void;
  sortOrder: '' | 'asc' | 'desc';
  onSortBattery?: () => void;
  renderCell: (row: IotDeviceRow, key: string) => React.ReactNode;
}) {
  const colSpan = columns.length + (showCheckbox ? 1 : 0);
  const allChecked = rows.length > 0 && rows.every((row) => selectedIds.includes(row.id));
  return (
    <div className="mw-saas-sheet-body">
      <table className="mw-qft-table">
        <thead>
          <tr>
            {showCheckbox ? (
              <th>
                <span className="sr-only">勾选</span>
                <input
                  type="checkbox"
                  aria-label="勾选"
                  checked={allChecked}
                  onChange={(event) => onToggleAll(event.target.checked)}
                />
              </th>
            ) : null}
            {columns.map((column) => (
              <th key={column.key}>
                {column.sortable ? (
                  <button type="button" onClick={onSortBattery}>
                    {column.label}{sortOrder === 'asc' ? ' ↑' : sortOrder === 'desc' ? ' ↓' : ''}
                  </button>
                ) : column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {loading ? (
            <tr>
              <td colSpan={colSpan} className="px-4 py-12 text-center text-[#8b8fa3]">正在加载...</td>
            </tr>
          ) : rows.length === 0 ? (
            <tr>
              <td colSpan={colSpan} className="px-4 py-12 text-center text-[#8b8fa3]">暂无数据</td>
            </tr>
          ) : rows.map((row) => (
            <tr key={row.id}>
              {showCheckbox ? (
                <td>
                  <input
                    type="checkbox"
                    aria-label={`勾选 ${row.deviceSerialNo}`}
                    checked={selectedIds.includes(row.id)}
                    onChange={(event) => onToggle(row.id, event.target.checked)}
                  />
                </td>
              ) : null}
              {columns.map((column) => (
                <td key={column.key}>{renderCell(row, column.key)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function IotDetailDialog({
  row,
  passwordNote,
  onClose,
}: {
  row: IotDeviceRow | null;
  passwordNote: boolean;
  onClose: () => void;
}) {
  if (!row) return null;
  return (
    <div role="dialog" aria-label="设备详情" className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4">
      <div className="w-full max-w-md rounded-[12px] bg-white p-5 shadow-xl">
        <h2 className="text-[16px] font-semibold text-[#191b2e]">设备详情</h2>
        <dl className="mt-3 space-y-2 text-[13px] text-[#3b4459]">
          <div>设备编号：{row.deviceSerialNo}</div>
          <div>绑定房源：{row.roomLabel || '—'}</div>
          <div>设备品牌：{row.brandName}</div>
          <div>管家：{row.butlerName || '—'}</div>
        </dl>
        {passwordNote ? <p className="mt-3 text-[12px] text-[#8b8fa3]">不展示门锁密码</p> : null}
        <button type="button" className="mw-btn mw-btn-outline mt-4" onClick={onClose}>关闭</button>
      </div>
    </div>
  );
}

export function IotBindDialog({
  open,
  title,
  deviceType,
  onClose,
  onBound,
}: {
  open: boolean;
  title: string;
  deviceType: string;
  onClose: () => void;
  onBound: () => Promise<void>;
}) {
  const { profile } = useAuth();
  const [vendorAccountId, setVendorAccountId] = useState('');
  const [roomId, setRoomId] = useState('');
  const [serial, setSerial] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  const vendors = useQuery({
    queryKey: ['iot-vendors', profile?.companyId],
    enabled: open && Boolean(profile),
    retry: false,
    queryFn: async () => (await apiRequest<VendorOption[]>('/api/v1/iot/vendor-accounts')).data,
  });
  const rooms = useQuery({
    queryKey: ['iot-bind-rooms', profile?.companyId],
    enabled: open && Boolean(profile),
    retry: false,
    queryFn: async () => {
      const payload = (await apiRequest<RoomOption[] | { items: RoomOption[] }>('/api/v1/rooms?pageSize=100')).data;
      return Array.isArray(payload) ? payload : payload.items;
    },
  });

  if (!open) return null;
  const room = (rooms.data ?? []).find((item) => item.id === roomId);

  async function submit() {
    if (!vendorAccountId || !room || serial.trim().length < 2) {
      setError('请选择厂商账号、房间，并填写至少 2 位设备编号');
      return;
    }
    setPending(true);
    setError('');
    try {
      await apiRequest('/api/v1/iot/devices', {
        method: 'POST',
        body: {
          vendorAccountId,
          storeId: room.storeId,
          housingId: room.housingId,
          roomId: room.id,
          deviceType,
          deviceSerialNo: serial.trim(),
          deviceName: name.trim() || `测试-勿用 ${title}`,
          autoAuthorizeFlag: true,
        },
      });
      setSerial('');
      setName('');
      await onBound();
    } catch (err) {
      setError(err instanceof Error ? err.message : '绑定没有成功');
    } finally {
      setPending(false);
    }
  }

  return (
    <div role="dialog" aria-label={title} className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4">
      <form
        className="w-full max-w-md rounded-[12px] bg-white p-5 shadow-xl"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <h2 className="text-[16px] font-semibold text-[#191b2e]">{title}</h2>
        <p className="mt-1 text-[12px] text-[#8b8fa3]">只写入本地绑定记录</p>
        <div className="mt-3 space-y-3">
          <SelectFilter
            label="厂商账号"
            value={vendorAccountId}
            onChange={setVendorAccountId}
            placeholder="请选择厂商账号"
            options={(vendors.data ?? []).map((item) => ({
              value: item.id,
              label: `${item.brandName} ${item.accountAlias}`,
            }))}
          />
          <SelectFilter
            label="房间"
            value={roomId}
            onChange={setRoomId}
            placeholder="请选择房间"
            options={(rooms.data ?? []).map((item) => ({
              value: item.id,
              label: `${item.communityName ?? ''} ${item.doorNumber ?? item.id} · ${item.roomNumber ?? ''}`.trim(),
            }))}
          />
          <TextFilter label="设备编号" value={serial} placeholder="设备编号" onChange={setSerial} />
          <TextFilter label="设备名称" value={name} placeholder="测试-勿用 设备名称" onChange={setName} />
        </div>
        {error ? <p role="alert" className="mt-3 text-[12px] text-[#a43e42]">{error}</p> : null}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className="mw-btn mw-btn-outline" onClick={onClose}>取消</button>
          <button type="submit" className="mw-btn mw-btn-primary" disabled={pending}>确定</button>
        </div>
      </form>
    </div>
  );
}

export function ColumnSettings({
  open,
  columns,
  hidden,
  onToggle,
}: {
  open: boolean;
  columns: IotColumn[];
  hidden: string[];
  onToggle: (key: string) => void;
}) {
  if (!open) return null;
  return (
    <div className="mx-4 mt-2 flex flex-wrap gap-3 rounded-[8px] border border-[#e6eaf2] bg-white px-3 py-2 text-[12px]">
      {columns.map((column) => (
        <label key={column.key} className="flex items-center gap-1">
          <input
            type="checkbox"
            checked={!hidden.includes(column.key)}
            onChange={() => onToggle(column.key)}
          />
          {column.label}
        </label>
      ))}
    </div>
  );
}

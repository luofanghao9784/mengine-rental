'use client';

import React, { useState } from 'react';
import { useWorkStores } from '@/lib/work-stores';
import { DeviceStatusPills } from './device-status-pills';
import { IotToolbar, type IotToolItem } from './iot-toolbar';
import {
  BUSINESS_OPTIONS,
  IotBindDialog,
  IotDataTable,
  IotDetailDialog,
  IotNotice,
  METER_SINGLE_TABLE_CONFIG_OPTIONS,
  SelectFilter,
  TextFilter,
  brandOptions,
  businessTypeLabel,
  downloadIotCsv,
  fetchIotExport,
  lowSurplusHint,
  onlineLabel,
  payModelLabel,
  rateText,
  useIotBrands,
  useIotUnified,
  useRefreshIotList,
  type IotColumn,
  type IotDeviceRow,
} from './iot-shared';

type MeterKind = 'ELECTRICITY_METER' | 'COLD_WATER_METER' | 'HOT_WATER_METER';

const COPY: Record<MeterKind, {
  bind: string;
  relayOn: string;
  relayOff: string;
  low: string;
  relayColumn: string;
  relayFilter: string;
  serial: string;
  price: string;
  unpaid: string;
  surplus: string;
  setting: string;
  checkbox: boolean;
  bottom: boolean;
}> = {
  ELECTRICITY_METER: {
    bind: '绑定电表',
    relayOn: '通电',
    relayOff: '断电',
    low: '低电量',
    relayColumn: '通电状态',
    relayFilter: '通电状态',
    serial: '电表编号',
    price: '单价（元/度）',
    unpaid: '待结算电量（度）',
    surplus: '剩余电量（度）',
    setting: '电表设置',
    checkbox: true,
    bottom: true,
  },
  COLD_WATER_METER: {
    bind: '绑定冷水表',
    relayOn: '通水',
    relayOff: '断水',
    low: '低水量',
    relayColumn: '通水状态',
    relayFilter: '通水状态',
    serial: '水表编号',
    price: '单价（元/吨）',
    unpaid: '待结算水量（吨）',
    surplus: '剩余水量（吨）',
    setting: '',
    checkbox: false,
    bottom: false,
  },
  HOT_WATER_METER: {
    bind: '绑定热水表',
    relayOn: '通水',
    relayOff: '断水',
    low: '低水量',
    relayColumn: '通水状态',
    relayFilter: '通水状态',
    serial: '水表编号',
    price: '单价（元/吨）',
    unpaid: '待结算水量（吨）',
    surplus: '剩余水量（吨）',
    setting: '',
    checkbox: false,
    bottom: false,
  },
};

interface MeterFilters {
  onlineState: string;
  storeId: string;
  businessType: string;
  propertyKeyword: string;
  brandNo: string;
  butlerKeyword: string;
  relayState: string;
}

const EMPTY_FILTERS: MeterFilters = {
  onlineState: '',
  storeId: '',
  businessType: '',
  propertyKeyword: '',
  brandNo: '',
  butlerKeyword: '',
  relayState: '',
};

export function MeterTab({ kind }: { kind: MeterKind }) {
  const copy = COPY[kind];
  const brands = useIotBrands();
  const stores = useWorkStores();
  const refresh = useRefreshIotList();
  const [filters, setFilters] = useState<MeterFilters>(EMPTY_FILTERS);
  const [pill, setPill] = useState('');
  const [notice, setNotice] = useState('');
  const [bindOpen, setBindOpen] = useState(false);
  const [detail, setDetail] = useState<IotDeviceRow | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const columns: IotColumn[] = [
    { key: 'relay', label: copy.relayColumn },
    { key: 'online', label: '联网状态' },
    { key: 'store', label: '店面' },
    { key: 'room', label: '绑定房源' },
    { key: 'business', label: '业务类型' },
    { key: 'brand', label: '设备品牌' },
    { key: 'serial', label: copy.serial },
    { key: 'pay', label: '付费模式' },
    { key: 'price', label: copy.price },
    { key: 'unpaid', label: copy.unpaid },
    { key: 'surplus', label: copy.surplus },
    { key: 'butler', label: '管家' },
    { key: 'actions', label: '操作' },
  ];

  const query = useIotUnified(kind, {
    page: '1',
    pageSize: '30',
    onlineState: filters.onlineState || undefined,
    storeId: filters.storeId || undefined,
    businessType: filters.businessType || undefined,
    propertyKeyword: filters.propertyKeyword || undefined,
    brandNo: filters.brandNo || undefined,
    butlerKeyword: filters.butlerKeyword || undefined,
    relayState: pill === 'on' ? '1' : pill === 'off' ? '0' : filters.relayState || undefined,
    lowSurplus: pill === 'low' ? 'true' : undefined,
  });
  const summary = query.data?.summary;
  const rows = query.data?.items ?? [];
  const visibleColumns = columns;
  const storeOptions = [
    { value: '', label: '全部' },
    ...((stores.data ?? []).map((store) => ({ value: store.id, label: store.storeName }))),
  ];

  function patch(partial: Partial<MeterFilters>) {
    setFilters((prev) => ({ ...prev, ...partial }));
    setPill('');
  }

  const tools: IotToolItem[] = [
    { label: copy.bind, onClick: () => setBindOpen(true) },
    { label: '导出', onClick: () => { void exportMeter(); } },
  ];

  async function exportMeter() {
    const payload = await fetchIotExport(kind, {
      page: '1',
      pageSize: '30',
      onlineState: filters.onlineState || undefined,
      storeId: filters.storeId || undefined,
      businessType: filters.businessType || undefined,
      propertyKeyword: filters.propertyKeyword || undefined,
      brandNo: filters.brandNo || undefined,
      butlerKeyword: filters.butlerKeyword || undefined,
      relayState: pill === 'on' ? '1' : pill === 'off' ? '0' : filters.relayState || undefined,
      lowSurplus: pill === 'low' ? 'true' : undefined,
    });
    await downloadIotCsv(
      `智能硬件-${copy.bind}.csv`,
      columns.filter((column) => column.key !== 'actions').map((column) => column.label),
      payload.items.map((row) => [
        relayLabel(row.relayState, copy.relayOn, copy.relayOff),
        onlineLabel(row.onlineState),
        row.storeName ?? '',
        row.roomLabel,
        businessTypeLabel(row.businessType),
        row.brandName,
        row.deviceSerialNo,
        payModelLabel(row.payModel),
        rateText(row.unitPrice),
        rateText(row.unpaidQuantity),
        rateText(row.surplusQuantity),
        row.butlerName ?? '',
      ]),
    );
  }

  return (
    <section aria-label={kind === 'ELECTRICITY_METER' ? '电表' : kind === 'COLD_WATER_METER' ? '冷水表' : '热水表'}>
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3">
        <IotToolbar tools={tools} />
      </div>
      <div className="mw-saas-sheet-filters flex flex-wrap items-center gap-3">
        <SelectFilter
          label="联网状态"
          value={filters.onlineState}
          options={[{ value: '', label: '全部' }, { value: '1', label: '在线' }, { value: '0', label: '离线' }]}
          onChange={(value) => patch({ onlineState: value })}
        />
        <SelectFilter label="店面" value={filters.storeId} options={storeOptions} onChange={(value) => patch({ storeId: value })} />
        <SelectFilter label="业务类型" value={filters.businessType} options={BUSINESS_OPTIONS} onChange={(value) => patch({ businessType: value })} />
        <TextFilter label="物业地址" value={filters.propertyKeyword} placeholder="物业地址" onChange={(value) => patch({ propertyKeyword: value })} />
        <SelectFilter label="设备品牌" value={filters.brandNo} options={brandOptions(brands.data, true)} onChange={(value) => patch({ brandNo: value })} />
        <TextFilter label="管家" value={filters.butlerKeyword} placeholder="管家姓名" onChange={(value) => patch({ butlerKeyword: value })} />
        <SelectFilter
          label={copy.relayFilter}
          value={filters.relayState}
          options={[{ value: '', label: '全部' }, { value: '1', label: copy.relayOn }, { value: '0', label: copy.relayOff }]}
          onChange={(value) => patch({ relayState: value })}
        />
        <SelectFilter
          label="单表配置"
          value=""
          disabled
          placeholder="待采集"
          options={METER_SINGLE_TABLE_CONFIG_OPTIONS.map((item) => ({ value: item, label: item }))}
        />
      </div>
      <DeviceStatusPills
        active={pill}
        onChange={(key) => setPill((prev) => (prev === key ? '' : key))}
        pills={[
          { key: 'on', label: copy.relayOn, count: summary?.onTotal ?? 0 },
          { key: 'off', label: copy.relayOff, count: summary?.offTotal ?? 0 },
          { key: 'low', label: copy.low, count: summary?.lowSurplusTotal ?? 0, title: lowSurplusHint() },
        ]}
      />
      <IotNotice text={notice} />
      <IotDataTable
        columns={visibleColumns}
        rows={rows}
        loading={query.isLoading}
        showCheckbox={copy.checkbox}
        selectedIds={selectedIds}
        sortOrder=""
        onToggle={(id, checked) => setSelectedIds((prev) => (checked ? [...prev, id] : prev.filter((item) => item !== id)))}
        onToggleAll={(checked) => setSelectedIds(checked ? rows.map((row) => row.id) : [])}
        renderCell={(row, key) => renderMeterCell(row, key, copy, () => setDetail(row), () => setNotice('未接入'))}
      />
      {copy.bottom ? (
        <div className="flex flex-wrap gap-2 border-t border-[#e6eaf2] px-4 py-3">
          <IotToolbar
            marker="data-qft-bottom"
            tools={[
              { label: '电表批量设置', unconnected: '未接入真实设备', onClick: () => setNotice('未接入真实设备') },
              { label: '关闭勾选的房间配置', unconnected: '未接入真实设备', onClick: () => setNotice('未接入真实设备') },
              { label: '关闭全部房间配置', unconnected: '未接入真实设备', onClick: () => setNotice('未接入真实设备') },
            ]}
          />
        </div>
      ) : null}
      <IotDetailDialog row={detail} passwordNote={false} onClose={() => setDetail(null)} />
      <IotBindDialog
        open={bindOpen}
        title={copy.bind}
        deviceType={kind}
        onClose={() => setBindOpen(false)}
        onBound={async () => {
          setBindOpen(false);
          setNotice('已写入本地绑定记录');
          await refresh();
        }}
      />
    </section>
  );
}

function relayLabel(relayState: number | null, onText: string, offText: string): string {
  if (relayState === 1) return onText;
  if (relayState === 0) return offText;
  return '—';
}

function renderMeterCell(
  row: IotDeviceRow,
  key: string,
  copy: (typeof COPY)[MeterKind],
  onDetail: () => void,
  onUnconnected: () => void,
) {
  if (key === 'relay') return relayLabel(row.relayState, copy.relayOn, copy.relayOff);
  if (key === 'online') return onlineLabel(row.onlineState);
  if (key === 'store') return row.storeName || '—';
  if (key === 'room') return row.roomLabel || '—';
  if (key === 'business') return businessTypeLabel(row.businessType);
  if (key === 'brand') return row.brandName;
  if (key === 'serial') return row.deviceSerialNo;
  if (key === 'pay') return payModelLabel(row.payModel);
  if (key === 'price') return rateText(row.unitPrice);
  if (key === 'unpaid') return rateText(row.unpaidQuantity);
  if (key === 'surplus') return rateText(row.surplusQuantity);
  if (key === 'butler') return row.butlerName || '—';
  if (key === 'actions') {
    return (
      <div className="flex gap-2">
        <button type="button" className="text-[12px] text-[#245ce5]" onClick={onDetail}>详情</button>
        {copy.setting ? (
          <button type="button" className="text-[12px] text-[#a43e42]" onClick={onUnconnected}>
            {copy.setting}<span className="ml-1">未接入</span>
          </button>
        ) : null}
      </div>
    );
  }
  return null;
}

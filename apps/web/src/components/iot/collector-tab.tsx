'use client';

import React, { useState } from 'react';
import { DeviceStatusPills } from './device-status-pills';
import { IotToolbar, type IotToolItem } from './iot-toolbar';
import {
  IotBindDialog,
  IotDataTable,
  IotDetailDialog,
  IotNotice,
  SelectFilter,
  TextFilter,
  brandOptions,
  downloadIotCsv,
  fetchIotExport,
  onlineLabel,
  useIotBrands,
  useIotUnified,
  useRefreshIotList,
  type IotColumn,
  type IotDeviceRow,
} from './iot-shared';

const COLUMNS: IotColumn[] = [
  { key: 'online', label: '联网状态' },
  { key: 'brand', label: '设备品牌' },
  { key: 'name', label: '采集器名称' },
  { key: 'serial', label: '采集器编号' },
  { key: 'linked', label: '关联设备数' },
  { key: 'reported', label: '最近上报' },
  { key: 'actions', label: '操作' },
];

export function CollectorTab() {
  const brands = useIotBrands();
  const refresh = useRefreshIotList();
  const [keyword, setKeyword] = useState('');
  const [onlineState, setOnlineState] = useState('');
  const [brandOverride, setBrandOverride] = useState<string | null>(null);
  const [linkState, setLinkState] = useState('');
  const [pill, setPill] = useState('all');
  const [notice, setNotice] = useState('');
  const [bindOpen, setBindOpen] = useState(false);
  const [detail, setDetail] = useState<IotDeviceRow | null>(null);

  const brandList = brands.data ?? [];
  const defaultBrand = brandList[0]?.brandNo ?? '';
  const brandNo = brandOverride ?? defaultBrand;
  const brandsReady = brands.isSuccess || brands.isError;
  const query = useIotUnified(
    'GATEWAY_COLLECTOR',
    {
      page: '1',
      pageSize: '30',
      keyword: keyword || undefined,
      onlineState: pill === 'online' ? '1' : pill === 'offline' ? '0' : onlineState || undefined,
      brandNo: brandNo || undefined,
      linkState: pill === 'linked' ? 'LINKED' : pill === 'unlinked' ? 'UNLINKED' : linkState || undefined,
    },
    brandsReady,
  );
  const summary = query.data?.summary;
  const rows = query.data?.items ?? [];
  const visibleColumns = COLUMNS;

  function resetAll() {
    setKeyword('');
    setOnlineState('');
    setBrandOverride(null);
    setLinkState('');
    setPill('all');
  }

  const tools: IotToolItem[] = [
    { label: '新增采集器', onClick: () => setBindOpen(true) },
    { label: '默认视图', onClick: resetAll },
    { label: '导出', onClick: () => { void exportCollector(); } },
  ];

  async function exportCollector() {
    const payload = await fetchIotExport('GATEWAY_COLLECTOR', {
      page: '1',
      pageSize: '30',
      keyword: keyword || undefined,
      onlineState: pill === 'online' ? '1' : pill === 'offline' ? '0' : onlineState || undefined,
      brandNo: brandNo || undefined,
      linkState: pill === 'linked' ? 'LINKED' : pill === 'unlinked' ? 'UNLINKED' : linkState || undefined,
    });
    await downloadIotCsv(
      '智能硬件-采集器.csv',
      ['联网状态', '设备品牌', '采集器名称', '采集器编号', '关联设备数', '最近上报'],
      payload.items.map((row) => [
        onlineLabel(row.onlineState),
        row.brandName,
        row.deviceName ?? '',
        row.deviceSerialNo,
        String(row.linkedDeviceCount ?? 0),
        row.lastSyncedAt ?? '',
      ]),
    );
  }

  return (
    <section aria-label="采集器">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3">
        <IotToolbar tools={tools} />
      </div>
      <div className="mw-saas-sheet-filters flex flex-wrap items-center gap-3">
        <TextFilter label="采集器" value={keyword} placeholder="采集器编号/名称" onChange={setKeyword} />
        <SelectFilter
          label="联网状态"
          value={onlineState}
          options={[{ value: '', label: '全部' }, { value: '1', label: '在线' }, { value: '0', label: '离线' }]}
          onChange={setOnlineState}
        />
        <SelectFilter
          label="设备品牌"
          value={brandNo}
          options={brandOptions(brandList, false)}
          placeholder={brandsReady ? '暂无品牌' : '正在加载品牌'}
          onChange={setBrandOverride}
        />
        <SelectFilter
          label="关联状态"
          value={linkState}
          options={[{ value: '', label: '全部' }, { value: 'LINKED', label: '已关联' }, { value: 'UNLINKED', label: '未关联' }]}
          onChange={setLinkState}
        />
      </div>
      <DeviceStatusPills
        active={pill}
        onChange={setPill}
        pills={[
          { key: 'all', label: '全部', count: summary?.total ?? 0 },
          { key: 'online', label: '在线', count: summary?.onlineTotal ?? 0 },
          { key: 'offline', label: '离线', count: summary?.offlineTotal ?? 0 },
          { key: 'unlinked', label: '未关联', count: summary?.unlinkedTotal ?? 0 },
          { key: 'linked', label: '已关联', count: summary?.linkedTotal ?? 0 },
        ]}
      />
      <IotNotice text={notice} />
      <IotDataTable
        columns={visibleColumns}
        rows={rows}
        loading={!brandsReady || query.isLoading}
        showCheckbox={false}
        selectedIds={[]}
        sortOrder=""
        onToggle={() => undefined}
        onToggleAll={() => undefined}
        renderCell={(row, key) => renderCollectorCell(row, key, () => setDetail(row))}
      />
      <IotDetailDialog row={detail} passwordNote={false} onClose={() => setDetail(null)} />
      <IotBindDialog
        open={bindOpen}
        title="新增采集器"
        deviceType="GATEWAY_COLLECTOR"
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

function renderCollectorCell(row: IotDeviceRow, key: string, onDetail: () => void) {
  if (key === 'online') return onlineLabel(row.onlineState);
  if (key === 'brand') return row.brandName;
  if (key === 'name') return row.deviceName || '—';
  if (key === 'serial') return row.deviceSerialNo;
  if (key === 'linked') return String(row.linkedDeviceCount ?? 0);
  if (key === 'reported') return row.lastSyncedAt || '—';
  if (key === 'actions') {
    return (
      <button type="button" className="text-[12px] text-[#245ce5]" onClick={onDetail}>详情</button>
    );
  }
  return null;
}

'use client';

import React, { useState } from 'react';
import { IotDetailDialog, IotUnbindDialog } from './iot-device-details';
import { DeviceStatusPills } from './device-status-pills';
import { IotToolbar, type IotToolItem } from './iot-toolbar';
import {
  IotBindDialog,
  IotDataTable,
  IotNotice,
  IotPagination,
  SelectFilter,
  TextFilter,
  brandOptions,
  downloadIotCsv,
  fetchIotExport,
  onlineLabel,
  iotExportNotice,
  useIotBrands,
  useIotPagination,
  useIotPermissions,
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
  const { canManage } = useIotPermissions();
  const refresh = useRefreshIotList();
  const pagination = useIotPagination();
  const { setPage } = pagination;
  const [keyword, setKeyword] = useState('');
  const [onlineState, setOnlineState] = useState('');
  const [brandOverride, setBrandOverride] = useState<string | null>(null);
  const [linkState, setLinkState] = useState('');
  const [pill, setPill] = useState('all');
  const [notice, setNotice] = useState('');
  const [bindOpen, setBindOpen] = useState(false);
  const [detail, setDetail] = useState<IotDeviceRow | null>(null);
  const [unbindTarget, setUnbindTarget] = useState<IotDeviceRow | null>(null);

  const brandList = brands.data ?? [];
  const defaultBrand = brandList[0]?.brandNo ?? '';
  const brandNo = brandOverride ?? defaultBrand;
  const brandsReady = brands.isSuccess || brands.isError;
  const params = {
    keyword: keyword || undefined,
    onlineState: pill === 'online' ? '1' : pill === 'offline' ? '0' : onlineState || undefined,
    brandNo: brandNo || undefined,
    linkState: pill === 'linked' ? 'LINKED' : pill === 'unlinked' ? 'UNLINKED' : linkState || undefined,
  };
  const query = useIotUnified('GATEWAY_COLLECTOR', {
    ...params, page: String(pagination.page), pageSize: String(pagination.pageSize),
  }, brandsReady);
  const summary = query.data?.summary;
  const rows = query.data?.items ?? [];
  const visibleColumns = COLUMNS;

  function resetAll() {
    setPage(1);
    setKeyword('');
    setOnlineState('');
    setBrandOverride(null);
    setLinkState('');
    setPill('all');
  }

  const tools: IotToolItem[] = [
    { label: '新增采集器', onClick: () => setBindOpen(true) },
    { label: '默认视图', onClick: resetAll },
    { label: '导出', onClick: () => { void exportCollector().catch((error: Error) => setNotice(error.message)); } },
  ];

  async function exportCollector() {
    const payload = await fetchIotExport('GATEWAY_COLLECTOR', params);
    setNotice(iotExportNotice(payload));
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
        <TextFilter label="采集器" value={keyword} placeholder="采集器编号/名称" onChange={(value) => { setPage(1); setKeyword(value); }} />
        <SelectFilter
          label="联网状态"
          value={onlineState}
          options={[{ value: '', label: '全部' }, { value: '1', label: '在线' }, { value: '0', label: '离线' }]}
          onChange={(value) => { setPage(1); setOnlineState(value); }}
        />
        <SelectFilter
          label="设备品牌"
          value={brandNo}
          options={brandOptions(brandList, false)}
          placeholder={brandsReady ? '暂无品牌' : '正在加载品牌'}
          onChange={(value) => { setPage(1); setBrandOverride(value); }}
        />
        <SelectFilter
          label="关联状态"
          value={linkState}
          options={[{ value: '', label: '全部' }, { value: 'LINKED', label: '已关联' }, { value: 'UNLINKED', label: '未关联' }]}
          onChange={(value) => { setPage(1); setLinkState(value); }}
        />
      </div>
      <DeviceStatusPills
        active={pill}
        onChange={(value) => { setPage(1); setPill(value); }}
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
        renderCell={(row, key) => renderCollectorCell(row, key, () => setDetail(row), canManage ? () => setUnbindTarget(row) : undefined)}
      />
      <IotPagination pagination={pagination} summary={summary} total={query.data?.pagination?.total ?? 0} />
      {detail && <IotDetailDialog row={detail} onClose={() => setDetail(null)} />}
      {unbindTarget && (
        <IotUnbindDialog
          row={unbindTarget}
          onClose={() => setUnbindTarget(null)}
          onUnbound={() => {
            setUnbindTarget(null);
            setPage(1);
            setNotice(`已解绑设备 ${unbindTarget.deviceSerialNo}`);
          }}
        />
      )}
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

function renderCollectorCell(row: IotDeviceRow, key: string, onDetail: () => void, onUnbind?: () => void) {
  if (key === 'online') return onlineLabel(row.onlineState);
  if (key === 'brand') return row.brandName;
  if (key === 'name') return row.deviceName || '—';
  if (key === 'serial') return row.deviceSerialNo;
  if (key === 'linked') return String(row.linkedDeviceCount ?? 0);
  if (key === 'reported') return row.lastSyncedAt || '—';
  if (key === 'actions') {
    return (
      <div className="flex flex-wrap gap-2">
        <button type="button" className="text-[12px] text-[#245ce5]" onClick={onDetail}>详情</button>
        {onUnbind && <button type="button" className="text-[12px] text-[#a43e42]" onClick={onUnbind}>解绑</button>}
      </div>
    );
  }
  return null;
}

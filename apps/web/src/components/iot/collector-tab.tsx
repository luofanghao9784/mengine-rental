'use client';

import React, { useState } from 'react';
import { IotDetailDialog, IotUnbindDialog } from './iot-device-details';
import { DeviceStatusPills } from './device-status-pills';
import { IotDeviceAuthDialog, IotHardwareConfigDialog } from './iot-hardware-dialogs';
import { IotSearchBox, IotToolbar, type IotToolItem } from './iot-toolbar';
import {
  FilterField,
  IotBindDialog,
  IotDataTable,
  IotNotice,
  IotPagination,
  SelectFilter,
  brandOptions,
  onlineLabel,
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
  const [keywordDraft, setKeywordDraft] = useState('');
  const [keyword, setKeyword] = useState('');
  const [onlineState, setOnlineState] = useState('');
  const [brandNo, setBrandNo] = useState('');
  const [linkState, setLinkState] = useState('');
  const [pill, setPill] = useState('all');
  const [notice, setNotice] = useState('');
  const [bindOpen, setBindOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [detail, setDetail] = useState<IotDeviceRow | null>(null);
  const [unbindTarget, setUnbindTarget] = useState<IotDeviceRow | null>(null);

  const brandList = brands.data ?? [];
  const params = {
    keyword: keyword || undefined,
    onlineState: pill === 'online' ? '1' : pill === 'offline' ? '0' : onlineState || undefined,
    brandNo: brandNo || undefined,
    linkState: pill === 'linked' ? 'LINKED' : pill === 'unlinked' ? 'UNLINKED' : linkState || undefined,
  };
  const query = useIotUnified('GATEWAY_COLLECTOR', {
    ...params, page: String(pagination.page), pageSize: String(pagination.pageSize),
  });
  const summary = query.data?.summary;
  const rows = query.data?.items ?? [];
  const visibleColumns = COLUMNS;

  function resetAll() {
    setPage(1);
    setKeywordDraft('');
    setKeyword('');
    setOnlineState('');
    setBrandNo('');
    setLinkState('');
    setPill('all');
    setNotice('');
  }

  function search() {
    setPage(1);
    setKeyword(keywordDraft);
  }

  const tools: IotToolItem[] = [
    { label: '设备异常', disabled: true, title: '弹窗内容待采集' },
    { label: '设备授权', onClick: () => setAuthOpen(true) },
    { label: '硬件配置', onClick: () => setConfigOpen(true) },
  ];

  return (
    <section aria-label="采集器">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3">
        <IotToolbar tools={tools} />
        <div className="flex flex-wrap items-center gap-2">
          <IotSearchBox
            value={keywordDraft}
            placeholder="搜索电表编号/物业地址/门牌号"
            onChange={setKeywordDraft}
          />
          <button type="button" className="mw-btn mw-btn-primary" onClick={() => setBindOpen(true)}>新增采集器</button>
        </div>
      </div>
      <div className="mw-saas-sheet-filters flex flex-wrap items-center gap-3">
        <SelectFilter
          label="联网状态"
          value={onlineState}
          options={[{ value: '', label: '全部' }, { value: '1', label: '在线' }, { value: '0', label: '离线' }]}
          onChange={(value) => {
            setPage(1);
            setOnlineState(value);
            setPill(
              value === '1'
                ? 'online'
                : value === '0'
                  ? 'offline'
                  : linkState === 'LINKED'
                    ? 'linked'
                    : linkState === 'UNLINKED'
                      ? 'unlinked'
                      : 'all',
            );
          }}
        />
        <SelectFilter
          label="设备品牌"
          value={brandNo}
          options={brandOptions(brandList, true)}
          placeholder="全部"
          onChange={(value) => { setPage(1); setBrandNo(value); }}
        />
        <SelectFilter
          label="关联状态"
          value={linkState}
          options={[{ value: '', label: '全部' }, { value: 'LINKED', label: '已关联' }, { value: 'UNLINKED', label: '未关联' }]}
          onChange={(value) => {
            setPage(1);
            setLinkState(value);
            setPill(
              value === 'LINKED'
                ? 'linked'
                : value === 'UNLINKED'
                  ? 'unlinked'
                  : onlineState === '1'
                    ? 'online'
                    : onlineState === '0'
                      ? 'offline'
                      : 'all',
            );
          }}
        />
        <FilterField label="搜索">
          <button type="button" className="mw-btn mw-btn-primary" onClick={search}>搜索</button>
        </FilterField>
        <FilterField label="重置">
          <button type="button" className="mw-btn mw-btn-outline" onClick={resetAll}>重置</button>
        </FilterField>
      </div>
      <DeviceStatusPills
        active={pill}
        onChange={(value) => {
          setPage(1);
          setPill(value);
          setOnlineState(value === 'online' ? '1' : value === 'offline' ? '0' : '');
          setLinkState(value === 'linked' ? 'LINKED' : value === 'unlinked' ? 'UNLINKED' : '');
        }}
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
        loading={query.isLoading}
        showCheckbox={false}
        selectedIds={[]}
        sortOrder=""
        onToggle={() => undefined}
        onToggleAll={() => undefined}
        renderCell={(row, key) => renderCollectorCell(row, key, () => setDetail(row), canManage ? () => setUnbindTarget(row) : undefined)}
      />
      <IotPagination pagination={pagination} summary={summary} total={query.data?.pagination?.total ?? 0} />
      {authOpen && <IotDeviceAuthDialog onClose={() => setAuthOpen(false)} />}
      {configOpen && <IotHardwareConfigDialog onClose={() => setConfigOpen(false)} />}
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

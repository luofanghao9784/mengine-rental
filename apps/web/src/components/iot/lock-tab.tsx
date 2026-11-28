'use client';

import React, { useState } from 'react';
import { IotDetailDialog, IotUnbindDialog } from './iot-device-details';
import { DeviceStatusPills } from './device-status-pills';
import { IotToolbar, type IotToolItem } from './iot-toolbar';
import {
  BUSINESS_OPTIONS,
  ColumnSettings,
  FilterField,
  IotBindDialog,
  IotDataTable,
  IotNotice,
  IotPagination,
  SelectFilter,
  TextFilter,
  brandOptions,
  businessTypeLabel,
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
  { key: 'room', label: '绑定房源' },
  { key: 'business', label: '业务类型' },
  { key: 'brand', label: '设备品牌' },
  { key: 'serial', label: '门锁编号' },
  { key: 'battery', label: '电量', sortable: true },
  { key: 'butler', label: '管家' },
  { key: 'actions', label: '操作' },
];

interface LockFilters {
  businessType: string;
  propertyKeyword: string;
  building: string;
  unitName: string;
  brandNo: string;
  butlerKeyword: string;
}

const EMPTY_FILTERS: LockFilters = {
  businessType: '',
  propertyKeyword: '',
  building: '',
  unitName: '',
  brandNo: '',
  butlerKeyword: '',
};

export function LockTab() {
  const brands = useIotBrands();
  const { canManage, canSeeHousing, housingPermissionKnown } = useIotPermissions();
  const refresh = useRefreshIotList();
  const pagination = useIotPagination();
  const { setPage } = pagination;
  const [draft, setDraft] = useState<LockFilters>(EMPTY_FILTERS);
  const [applied, setApplied] = useState<LockFilters>(EMPTY_FILTERS);
  const [keywordDraft, setKeywordDraft] = useState('');
  const [keyword, setKeyword] = useState('');
  const [pill, setPill] = useState('all');
  const [abnormalOnly, setAbnormalOnly] = useState(false);
  const [sortOrder, setSortOrder] = useState<'' | 'asc' | 'desc'>('');
  const [hidden, setHidden] = useState<string[]>([]);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [bindOpen, setBindOpen] = useState(false);
  const [detail, setDetail] = useState<IotDeviceRow | null>(null);
  const [unbindTarget, setUnbindTarget] = useState<IotDeviceRow | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const params = {
    keyword: keyword || undefined,
    businessType: applied.businessType || undefined,
    propertyKeyword: canSeeHousing ? applied.propertyKeyword || undefined : undefined,
    building: canSeeHousing ? applied.building || undefined : undefined,
    unitName: canSeeHousing ? applied.unitName || undefined : undefined,
    brandNo: applied.brandNo || undefined,
    butlerKeyword: applied.butlerKeyword || undefined,
    abnormalOnly: abnormalOnly ? 'true' : undefined,
    onlineState: pill === 'online' ? '1' : pill === 'offline' ? '0' : undefined,
    lowBattery: pill === 'battery' ? 'true' : undefined,
    sort: sortOrder ? 'battery' : undefined,
    sortOrder: sortOrder || undefined,
  };
  const query = useIotUnified('SMART_LOCK', {
    ...params, page: String(pagination.page), pageSize: String(pagination.pageSize),
  });
  const summary = query.data?.summary;
  const rows = query.data?.items ?? [];
  const visibleColumns = COLUMNS.filter((column) => !hidden.includes(column.key));

  function resetAll() {
    setPage(1);
    setDraft(EMPTY_FILTERS);
    setApplied(EMPTY_FILTERS);
    setKeywordDraft('');
    setKeyword('');
    setPill('all');
    setAbnormalOnly(false);
    setSortOrder('');
    setHidden([]);
    setSelectedIds([]);
  }

  function search() {
    setPage(1);
    setApplied(draft);
    setKeyword(keywordDraft);
  }

  const tools: IotToolItem[] = [
    {
      label: '综合查询',
      kind: 'search',
      placeholder: housingPermissionKnown && !canSeeHousing ? '搜索门锁编号/名称' : '搜索门锁编号/物业地址/门…',
      value: keywordDraft,
      onChange: setKeywordDraft,
    },
    { label: '默认视图', onClick: resetAll },
    { label: '批量设置', unconnected: '未接入', onClick: () => setNotice('未接入') },
    { label: '设备异常', pressed: abnormalOnly, onClick: () => { setPage(1); setAbnormalOnly((value) => !value); } },
    { label: '设备授权', unconnected: '未接入', onClick: () => setNotice('未接入') },
    { label: '硬件配置', unconnected: '未接入', onClick: () => setNotice('未接入') },
    { label: '+ 绑定门锁', onClick: () => setBindOpen(true) },
    { label: '导出', onClick: () => { void exportLock().catch((error: Error) => setNotice(error.message)); } },
    { label: '列设置', onClick: () => setColumnsOpen((value) => !value) },
  ];

  async function exportLock() {
    const payload = await fetchIotExport('SMART_LOCK', params);
    setNotice(iotExportNotice(payload));
    await downloadIotCsv(
      '智能硬件-门锁.csv',
      ['联网状态', '绑定房源', '业务类型', '设备品牌', '门锁编号', '电量', '管家'],
      payload.items.map((row) => [
        onlineLabel(row.onlineState),
        row.roomLabel,
        businessTypeLabel(row.businessType),
        row.brandName,
        row.deviceSerialNo,
        row.batteryPct === null ? '—' : String(row.batteryPct),
        row.butlerName ?? '',
      ]),
    );
  }

  return (
    <section aria-label="门锁">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3">
        <IotToolbar tools={tools} />
      </div>
      <div className="mw-saas-sheet-filters flex flex-wrap items-center gap-3">
        <SelectFilter label="业务类型" value={draft.businessType} options={BUSINESS_OPTIONS} onChange={(value) => setDraft((prev) => ({ ...prev, businessType: value }))} />
        <TextFilter label="物业地址" disabled={!canSeeHousing} value={draft.propertyKeyword} placeholder="物业地址" onChange={(value) => setDraft((prev) => ({ ...prev, propertyKeyword: value }))} />
        <TextFilter label="座栋" disabled={!canSeeHousing} value={draft.building} placeholder="座栋" onChange={(value) => setDraft((prev) => ({ ...prev, building: value }))} />
        <TextFilter label="单元" disabled={!canSeeHousing} value={draft.unitName} placeholder="单元" onChange={(value) => setDraft((prev) => ({ ...prev, unitName: value }))} />
        <SelectFilter label="设备品牌" value={draft.brandNo} options={brandOptions(brands.data, true)} onChange={(value) => setDraft((prev) => ({ ...prev, brandNo: value }))} />
        <TextFilter label="管家" value={draft.butlerKeyword} placeholder="管家姓名" onChange={(value) => setDraft((prev) => ({ ...prev, butlerKeyword: value }))} />
        <FilterField label="搜索">
          <button type="button" className="mw-btn mw-btn-primary" onClick={search}>搜索</button>
        </FilterField>
        <FilterField label="重置">
          <button type="button" className="mw-btn mw-btn-outline" onClick={resetAll}>重置</button>
        </FilterField>
      </div>
      <DeviceStatusPills
        active={pill}
        onChange={(value) => { setPage(1); setPill(value); }}
        pills={[
          { key: 'all', label: '全部', count: summary?.total ?? 0 },
          { key: 'online', label: '在线', count: summary?.onlineTotal ?? 0 },
          { key: 'offline', label: '离线', count: summary?.offlineTotal ?? 0 },
          {
            key: 'battery',
            label: '电量预警',
            count: summary?.lowBatteryTotal ?? 0,
            danger: true,
            title: '电量预警阈值待与全房通核对',
          },
        ]}
      />
      <IotNotice text={notice} />
      <ColumnSettings
        open={columnsOpen}
        columns={COLUMNS}
        hidden={hidden}
        onToggle={(key) => setHidden((prev) => (prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]))}
      />
      <IotDataTable
        columns={visibleColumns}
        rows={rows}
        loading={query.isLoading}
        showCheckbox
        selectedIds={selectedIds}
        sortOrder={sortOrder}
        onSortBattery={() => { setPage(1); setSortOrder((prev) => (prev === '' ? 'asc' : prev === 'asc' ? 'desc' : '')); }}
        onToggle={(id, checked) => setSelectedIds((prev) => (checked ? [...prev, id] : prev.filter((item) => item !== id)))}
        onToggleAll={(checked) => setSelectedIds(checked ? rows.map((row) => row.id) : [])}
        renderCell={(row, key) => renderLockCell(row, key, () => setDetail(row), () => setNotice('未接入'), canManage ? () => setUnbindTarget(row) : undefined)}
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
        title="绑定门锁"
        deviceType="SMART_LOCK"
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

function renderLockCell(
  row: IotDeviceRow,
  key: string,
  onDetail: () => void,
  onUnconnected: () => void,
  onUnbind?: () => void,
) {
  if (key === 'online') return onlineLabel(row.onlineState);
  if (key === 'room') return row.roomLabel || '—';
  if (key === 'business') return businessTypeLabel(row.businessType);
  if (key === 'brand') return row.brandName;
  if (key === 'serial') return row.deviceSerialNo;
  if (key === 'battery') {
    return (
      <span className={row.lowBatteryFlag ? 'font-semibold text-[#a43e42]' : ''}>
        {row.batteryPct === null ? '—' : `${row.batteryPct}%`}
      </span>
    );
  }
  if (key === 'butler') return row.butlerName || '—';
  if (key === 'actions') {
    return (
      <div className="flex flex-wrap gap-2">
        <button type="button" className="text-[12px] text-[#245ce5]" onClick={onDetail}>详情</button>
        {onUnbind && <button type="button" className="text-[12px] text-[#a43e42]" onClick={onUnbind}>解绑</button>}
        <button type="button" className="text-[12px] text-[#a43e42]" onClick={onUnconnected}>
          远程开锁<span className="ml-1">未接入</span>
        </button>
      </div>
    );
  }
  return null;
}

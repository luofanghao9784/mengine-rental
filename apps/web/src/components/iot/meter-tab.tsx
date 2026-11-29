'use client';

import React, { useState } from 'react';
import { useWorkStores } from '@/lib/work-stores';
import { IotDetailDialog, IotUnbindDialog } from './iot-device-details';
import { DeviceStatusPills } from './device-status-pills';
import { IotDeviceAuthDialog, IotHardwareConfigDialog } from './iot-hardware-dialogs';
import { IotUtilityRules } from './iot-utility-rules';
import { IotSearchBox, IotToolbar, type IotToolItem } from './iot-toolbar';
import {
  BUSINESS_OPTIONS,
  IotBindDialog,
  IotDataTable,
  IotNotice,
  IotPagination,
  METER_SINGLE_TABLE_CONFIG_OPTIONS,
  SelectFilter,
  TextFilter,
  brandOptions,
  businessTypeLabel,
  lowSurplusHint,
  onlineLabel,
  payModelLabel,
  rateText,
  useIotBrands,
  useIotPagination,
  useIotPermissions,
  useIotUnified,
  useRefreshIotList,
  type IotColumn,
  type IotDeviceRow,
  type MeterKind,
} from './iot-shared';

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
  batchLabel: string;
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
    price: '单价(元/度)',
    unpaid: '待结算电量(度)',
    surplus: '剩余电量(度)',
    setting: '电表设置',
    batchLabel: '电表批量设置',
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
    price: '单价(元/吨)',
    unpaid: '待结算水量(吨)',
    surplus: '剩余水量(吨)',
    setting: '',
    batchLabel: '水表批量设置',
    checkbox: true,
    bottom: true,
  },
  HOT_WATER_METER: {
    bind: '绑定热水表',
    relayOn: '通水',
    relayOff: '断水',
    low: '低水量',
    relayColumn: '通水状态',
    relayFilter: '通水状态',
    serial: '水表编号',
    price: '单价(元/吨)',
    unpaid: '待结算水量(吨)',
    surplus: '剩余水量(吨)',
    setting: '',
    batchLabel: '水表批量设置',
    checkbox: true,
    bottom: true,
  },
};

interface MeterFilters {
  onlineState: string;
  storeId: string;
  businessType: string;
  propertyKeyword: string;
  brandNo: string;
  butlerKeyword: string;
}

const EMPTY_FILTERS: MeterFilters = {
  onlineState: '',
  storeId: '',
  businessType: '',
  propertyKeyword: '',
  brandNo: '',
  butlerKeyword: '',
};

export function MeterTab({ kind, roomId, onClearRoom }: { kind: MeterKind; roomId?: string; onClearRoom?: () => void }) {
  const copy = COPY[kind];
  const brands = useIotBrands();
  const { canManage, canSeeHousing } = useIotPermissions();
  const stores = useWorkStores();
  const refresh = useRefreshIotList();
  const pagination = useIotPagination();
  const { setPage } = pagination;
  const [filters, setFilters] = useState<MeterFilters>(EMPTY_FILTERS);
  const [pill, setPill] = useState('all');
  const [keyword, setKeyword] = useState('');
  const [notice, setNotice] = useState('');
  const [bindOpen, setBindOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [detail, setDetail] = useState<{ row: IotDeviceRow; tab?: 'recharge' | 'records' } | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [unbindTarget, setUnbindTarget] = useState<IotDeviceRow | null>(null);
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

  const params = {
    keyword: keyword || undefined,
    onlineState: filters.onlineState || undefined,
    storeId: filters.storeId || undefined,
    businessType: filters.businessType || undefined,
    propertyKeyword: canSeeHousing ? filters.propertyKeyword || undefined : undefined,
    roomId: canSeeHousing ? roomId : undefined,
    brandNo: filters.brandNo || undefined,
    butlerKeyword: filters.butlerKeyword || undefined,
    relayState: pill === 'on' ? '1' : pill === 'off' ? '0' : undefined,
    lowSurplus: pill === 'low' ? 'true' : undefined,
  };
  const query = useIotUnified(kind, {
    ...params, page: String(pagination.page), pageSize: String(pagination.pageSize),
  });
  const summary = query.data?.summary;
  const rows = query.data?.items ?? [];
  const visibleColumns = columns;
  const storeOptions = [
    { value: '', label: '全部' },
    ...((stores.data ?? []).map((store) => ({ value: store.id, label: store.storeName }))),
  ];

  function patch(partial: Partial<MeterFilters>) {
    setPage(1);
    setFilters((prev) => ({ ...prev, ...partial }));
  }

  function resetAll() {
    setPage(1);
    setFilters(EMPTY_FILTERS);
    setKeyword('');
    setPill('all');
    setSelectedIds([]);
    setNotice('');
  }

  function batchNotice() {
    setNotice(selectedIds.length === 0 ? '至少选择一条数据！' : '弹窗内容待采集');
  }

  const tools: IotToolItem[] = [
    { label: '默认视图', onClick: resetAll },
    { label: '批量绑定', onClick: batchNotice },
    { label: '设备异常', disabled: true, title: '弹窗内容待采集' },
    { label: '设备授权', onClick: () => setAuthOpen(true) },
    { label: '硬件配置', onClick: () => setConfigOpen(true) },
  ];

  return (
    <section aria-label={kind === 'ELECTRICITY_METER' ? '电表' : kind === 'COLD_WATER_METER' ? '冷水表' : '热水表'}>
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3">
        <IotToolbar tools={tools} />
        <div className="flex flex-wrap items-center gap-2">
          <IotSearchBox
            value={keyword}
            placeholder="搜索电表编号/物业地址/门牌号"
            onChange={(value) => { setPage(1); setKeyword(value); }}
          />
          {canManage && <button type="button" className="mw-btn mw-btn-outline" onClick={() => setRulesOpen(true)}>水电规则</button>}
          <button type="button" className="mw-btn mw-btn-primary" onClick={() => setBindOpen(true)}>{copy.bind}</button>
        </div>
      </div>
      {roomId && canSeeHousing && (
        <div className="flex items-center gap-2 px-4 pt-2 text-[13px]">
          <span>当前房间的水电表</span>
          <button type="button" className="text-[#245ce5]" onClick={onClearRoom}>查看全部房间</button>
        </div>
      )}
      <div className="mw-saas-sheet-filters flex flex-wrap items-center gap-3">
        <SelectFilter
          label="联网状态"
          value={filters.onlineState}
          options={[{ value: '', label: '全部' }, { value: '1', label: '在线' }, { value: '0', label: '离线' }]}
          onChange={(value) => patch({ onlineState: value })}
        />
        <SelectFilter label="店面" value={filters.storeId} options={storeOptions} onChange={(value) => patch({ storeId: value })} />
        <SelectFilter label="业务类型" value={filters.businessType} options={BUSINESS_OPTIONS} onChange={(value) => patch({ businessType: value })} />
        <TextFilter label="物业地址" disabled={!canSeeHousing} value={filters.propertyKeyword} placeholder="物业地址" onChange={(value) => patch({ propertyKeyword: value })} />
        <SelectFilter label="设备品牌" value={filters.brandNo} options={brandOptions(brands.data, true)} onChange={(value) => patch({ brandNo: value })} />
        <TextFilter label="管家" value={filters.butlerKeyword} placeholder="管家姓名" onChange={(value) => patch({ butlerKeyword: value })} />
        <SelectFilter
          label={copy.relayFilter}
          value={pill === 'on' ? '1' : pill === 'off' ? '0' : ''}
          options={[{ value: '', label: '全部' }, { value: '1', label: copy.relayOn }, { value: '0', label: copy.relayOff }]}
          onChange={(value) => {
            setPage(1);
            setPill(value === '1' ? 'on' : value === '0' ? 'off' : 'all');
          }}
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
        onChange={(key) => { setPage(1); setPill((prev) => (prev === key ? 'all' : key)); }}
        pills={[
          { key: 'all', label: '全部', count: summary?.total ?? 0 },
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
        renderCell={(row, key) => renderMeterCell(
          row, key, copy, () => setDetail({ row }), () => setNotice('未接入'),
          canManage ? () => setUnbindTarget(row) : undefined,
          canManage ? (tab) => setDetail({ row, tab }) : undefined,
        )}
      />
      <IotPagination pagination={pagination} summary={summary} total={query.data?.pagination?.total ?? 0} />
      {copy.bottom ? (
        <div className="mw-saas-sheet-filters flex flex-wrap items-center gap-3">
          <IotToolbar
            marker="data-qft-bottom"
            tools={[
              { label: copy.batchLabel, onClick: batchNotice },
              { label: `关闭勾选的房间配置（${selectedIds.length}）`, unconnected: '未接入真实设备', onClick: () => setNotice('未接入真实设备') },
              { label: '关闭全部房间配置', unconnected: '未接入真实设备', onClick: () => setNotice('未接入真实设备') },
            ]}
          />
        </div>
      ) : null}
      {authOpen && <IotDeviceAuthDialog onClose={() => setAuthOpen(false)} />}
      {configOpen && <IotHardwareConfigDialog onClose={() => setConfigOpen(false)} />}
      {detail && <IotDetailDialog row={detail.row} initialTab={detail.tab} onClose={() => setDetail(null)} />}
      {rulesOpen && <IotUtilityRules onClose={() => setRulesOpen(false)} />}
      {unbindTarget && (
        <IotUnbindDialog
          row={unbindTarget}
          onClose={() => setUnbindTarget(null)}
          onUnbound={() => {
            setUnbindTarget(null);
            setSelectedIds((prev) => prev.filter((id) => id !== unbindTarget.id));
            setPage(1);
            setNotice(`已解绑设备 ${unbindTarget.deviceSerialNo}`);
          }}
        />
      )}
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
  onUnbind?: () => void,
  onMeterAction?: (tab: 'recharge' | 'records') => void,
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
      <div className="flex flex-wrap gap-2">
        <button type="button" className="text-[12px] text-[#245ce5]" onClick={onDetail}>详情</button>
        {onUnbind && <button type="button" className="text-[12px] text-[#a43e42]" onClick={onUnbind}>解绑</button>}
        {onMeterAction && (
          <>
            <button type="button" className="text-[12px] text-[#245ce5]" onClick={() => onMeterAction('recharge')}>充值</button>
            <button type="button" className="text-[12px] text-[#245ce5]" onClick={() => onMeterAction('records')}>充值与抄表记录</button>
          </>
        )}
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
